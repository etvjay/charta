import type { SqliteDb } from "../db/sqlite.js";
import { AbiCoder, keccak256, toUtf8Bytes } from "ethers";
import type {
  ApiKeyIdentity,
  CreateDealInput,
  DealRecord,
  ScopedDealView,
  ScopedLegView,
  StoredDealLeg,
} from "../domain/types.js";
import { deriveStealthEnvelope } from "../crypto/stealth.js";
import { buildDealMerkleTree } from "../crypto/merkle.js";

const abiCoder = AbiCoder.defaultAbiCoder();

function canonicalizeJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalizeJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b)
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export class DealService {
  constructor(private readonly db: SqliteDb) {}

  createDeal(
    input: CreateDealInput,
    originator: ApiKeyIdentity,
    idempotencyKey?: string,
    method = "POST",
    path = "/api/deals"
  ): { statusCode: number; body: Record<string, unknown> } {
    const actorKey = originator.actorAddress.toLowerCase();
    const requestHash = keccak256(toUtf8Bytes(canonicalizeJson(input)));

    if (idempotencyKey) {
      const existing = this.db
        .prepare(
          `SELECT request_hash, response_json FROM idempotency_keys
           WHERE actor_address = ? AND method = ? AND path = ? AND idempotency_key = ?`
        )
        .get(actorKey, method, path, idempotencyKey) as
        | { request_hash: string; response_json: string }
        | undefined;

      if (existing) {
        if (existing.request_hash !== requestHash) {
          throw new HttpError(422, "Idempotency-Key reused with different payload");
        }
        return { statusCode: 200, body: JSON.parse(existing.response_json) as Record<string, unknown> };
      }
    }

    const legIndices = new Set(input.legs.map((l) => l.legIndex));
    if (legIndices.size !== input.legs.length) {
      throw new HttpError(400, "Duplicate legIndex in deal legs");
    }

    const dup = this.db
      .prepare("SELECT deal_id FROM deals WHERE deal_id = ?")
      .get(input.dealId) as { deal_id: string } | undefined;
    if (dup) {
      throw new HttpError(409, "Deal already exists");
    }

    const dealIdBytes32 = keccak256(toUtf8Bytes(input.dealId));
    let totalAmount = 0n;

    const preparedLegs = input.legs.map((leg) => {
      const amt = BigInt(leg.amountBaseUnits);
      if (amt <= 0n) throw new HttpError(400, "Leg amount must be positive 6-decimal base units");
      totalAmount += amt;

      const stealthEnvelope = deriveStealthEnvelope(
        dealIdBytes32,
        leg.legIndex,
        leg.actorSpendingPubKey,
        leg.amountBaseUnits
      );
      const merkleLeaf = keccak256(
        abiCoder.encode(
          ["bytes32", "uint8", "bytes32", "uint256"],
          [dealIdBytes32, leg.legIndex, stealthEnvelope.commitment, amt]
        )
      );

      return { ...leg, dealId: input.dealId, stealthEnvelope, merkleLeaf };
    });

    const { root: dealRoot, proofs } = buildDealMerkleTree(preparedLegs.map((l) => l.merkleLeaf));
    const storedLegs: StoredDealLeg[] = preparedLegs.map((leg, i) => ({
      ...leg,
      merkleProof: proofs[i],
      approvedBy: [],
    }));

    const createdAt = new Date().toISOString();
    const responseBody = {
      dealId: input.dealId,
      dealIdBytes32,
      dealRoot,
      totalAmountBaseUnits: totalAmount.toString(),
      expiresAt: input.expiresAt,
      status: "DRAFT",
      commitments: storedLegs.map((l) => l.stealthEnvelope.commitment),
      legThresholds: storedLegs.map((l) => l.approvalThreshold),
    };

    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `INSERT INTO deals (deal_id, deal_id_bytes32, originator_address, originator_qie_id, deal_root, total_amount_base_units, expires_at, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          input.dealId,
          dealIdBytes32,
          originator.actorAddress,
          originator.qieId,
          dealRoot,
          totalAmount.toString(),
          input.expiresAt,
          "DRAFT",
          createdAt
        );

      const insertLeg = this.db.prepare(
        `INSERT INTO deal_legs (deal_id, leg_index, payload_json) VALUES (?, ?, ?)`
      );
      for (const leg of storedLegs) {
        insertLeg.run(input.dealId, leg.legIndex, JSON.stringify(leg));
      }

      if (idempotencyKey) {
        this.db
          .prepare(
            `INSERT INTO idempotency_keys (actor_address, method, path, idempotency_key, request_hash, status_code, response_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            actorKey,
            method,
            path,
            idempotencyKey,
            requestHash,
            201,
            JSON.stringify(responseBody),
            createdAt
          );
      }

      this.db
        .prepare(
          `INSERT INTO audit_events (deal_id, actor_address, action, detail_json, created_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(input.dealId, originator.actorAddress, "DEAL_CREATED", JSON.stringify({ dealRoot }), createdAt);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    return { statusCode: 201, body: responseBody };
  }

  getDealRecord(dealId: string): DealRecord {
    const row = this.db
      .prepare(`SELECT * FROM deals WHERE deal_id = ?`)
      .get(dealId) as
      | {
          deal_id: string;
          deal_id_bytes32: string;
          originator_address: string;
          originator_qie_id: string;
          deal_root: string;
          total_amount_base_units: string;
          expires_at: number;
          status: DealRecord["status"];
          created_at: string;
        }
      | undefined;

    if (!row) throw new HttpError(404, "Deal not found");
    return {
      dealId: row.deal_id,
      dealIdBytes32: row.deal_id_bytes32,
      originatorAddress: row.originator_address,
      originatorQieId: row.originator_qie_id,
      dealRoot: row.deal_root,
      totalAmountBaseUnits: row.total_amount_base_units,
      expiresAt: row.expires_at,
      status: row.status,
      createdAt: row.created_at,
    };
  }

  getAllStoredLegs(dealId: string): StoredDealLeg[] {
    const rows = this.db
      .prepare(`SELECT payload_json FROM deal_legs WHERE deal_id = ? ORDER BY leg_index ASC`)
      .all(dealId) as { payload_json: string }[];
    return rows.map((r) => JSON.parse(r.payload_json) as StoredDealLeg);
  }

  getScopedView(dealId: string, viewer: ApiKeyIdentity): ScopedDealView {
    const deal = this.getDealRecord(dealId);
    const legs = this.getAllStoredLegs(dealId);
    const viewerLower = viewer.actorAddress.toLowerCase();
    const isOriginator = deal.originatorAddress.toLowerCase() === viewerLower;

    const scopedLegs: ScopedLegView[] = [];
    for (const leg of legs) {
      const isActor = leg.actorAddress.toLowerCase() === viewerLower;
      const isApprover = leg.approverAddresses.some((a) => a.toLowerCase() === viewerLower);
      const isObserver = leg.observerAddresses.some((a) => a.toLowerCase() === viewerLower);

      if (!isOriginator && !isActor && !isApprover && !isObserver) {
        continue;
      }

      const role: ScopedLegView["role"] = isOriginator
        ? "ORIGINATOR"
        : isActor
          ? "ACTOR"
          : isApprover
            ? "APPROVER"
            : "OBSERVER";

      const redactedSet = new Set(
        isOriginator
          ? []
          : isActor
            ? leg.redactedFieldsForActor
            : leg.redactedFieldsForObserver
      );

      const projectedTerms: Record<string, string> = {};
      for (const [k, v] of Object.entries(leg.terms)) {
        if (!redactedSet.has(k)) {
          projectedTerms[k] = v;
        }
      }

      scopedLegs.push({
        legIndex: leg.legIndex,
        role,
        title: leg.title,
        actorQieId: isActor || isOriginator ? leg.actorQieId : undefined,
        amountBaseUnits: leg.amountBaseUnits,
        approvalThreshold: leg.approvalThreshold,
        approvedBy: leg.approvedBy,
        terms: projectedTerms,
        encryptedTermsBlob: leg.encryptedTermsBlob,
        stealthEnvelope: isActor ? leg.stealthEnvelope : undefined,
        merkleLeaf: leg.merkleLeaf,
        merkleProof: leg.merkleProof,
        settledTxHash: leg.settledTxHash,
      });
    }

    if (scopedLegs.length === 0) {
      throw new HttpError(403, "Forbidden: no scoped subtransaction view for caller");
    }

    return {
      dealId: deal.dealId,
      dealIdBytes32: deal.dealIdBytes32,
      dealRoot: deal.dealRoot,
      expiresAt: deal.expiresAt,
      status: deal.status,
      viewerAddress: viewer.actorAddress,
      viewerQieId: viewer.qieId,
      legs: scopedLegs,
    };
  }

  listDealsForActor(
    viewer: ApiKeyIdentity,
    statusFilter?: string,
    limit: number = 20,
    offset: number = 0
  ): { deals: DealRecord[]; total: number } {
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const safeOffset = Math.max(0, offset);

    const rows = statusFilter
      ? (this.db
          .prepare(`SELECT * FROM deals WHERE status = ? ORDER BY created_at DESC`)
          .all(statusFilter) as Record<string, unknown>[])
      : (this.db.prepare(`SELECT * FROM deals ORDER BY created_at DESC`).all() as Record<
          string,
          unknown
        >[]);

    const viewerLower = viewer.actorAddress.toLowerCase();
    const authorized: DealRecord[] = [];

    for (const row of rows) {
      const dealId = row.deal_id as string;
      const isOrig = (row.originator_address as string).toLowerCase() === viewerLower;
      let hasLegAccess = isOrig;
      if (!hasLegAccess) {
        const legs = this.getAllStoredLegs(dealId);
        hasLegAccess = legs.some(
          (l) =>
            l.actorAddress.toLowerCase() === viewerLower ||
            l.approverAddresses.some((a) => a.toLowerCase() === viewerLower) ||
            l.observerAddresses.some((a) => a.toLowerCase() === viewerLower)
        );
      }
      if (hasLegAccess) {
        authorized.push({
          dealId,
          dealIdBytes32: row.deal_id_bytes32 as string,
          originatorAddress: row.originator_address as string,
          originatorQieId: row.originator_qie_id as string,
          dealRoot: row.deal_root as string,
          totalAmountBaseUnits: isOrig ? (row.total_amount_base_units as string) : "REDACTED",
          expiresAt: row.expires_at as number,
          status: row.status as DealRecord["status"],
          createdAt: row.created_at as string,
        });
      }
    }

    return {
      deals: authorized.slice(safeOffset, safeOffset + safeLimit),
      total: authorized.length,
    };
  }
}
