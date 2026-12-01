import type { DbClient } from "../db/client.js";
import { keccak256, toUtf8Bytes } from "ethers";
import type {
  ApiKeyIdentity,
  CreateDealInput,
  DealRecord,
  ScopedDealView,
  SealedGroup,
  SealedTerms,
  ScopedLegView,
  StoredDealLeg,
} from "../domain/types.js";
import { deriveStealthEnvelope } from "../crypto/stealth.js";
import { buildDealMerkleTree, computeLegLeaf } from "../crypto/merkle.js";
import { readTransferApprovals } from "../domain/transferApprovals.js";
import { computeDealId, isDealSalt, randomDealSalt } from "../crypto/dealId.js";

/** Per-leg caps. The vault accepts more, but the API keeps leg state and responses bounded. */
export const MAX_APPROVERS_PER_LEG = 16;
export const MAX_OBSERVERS_PER_LEG = 64;
/** Decimal integer in base units, no leading zeros. */
export const AMOUNT_BASE_UNITS_PATTERN = /^(0|[1-9][0-9]{0,14})$/;
const EVM_ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/;

export function canonicalizeJson(value: unknown): string {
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

/**
 * Checks a deal before any write or compliance screening. Throws HttpError(400) with a fixed message.
 * Runs for every creation path (JSON, pain.001, x402), so the rules cannot be bypassed by a route.
 */
export const MAX_SEALED_GROUPS = 32;
export const MAX_SEALED_WRAPS_PER_GROUP = 64;
export const MAX_SEALED_CT_HEX = 2 + 2 * 32_768;
const HEX_PATTERN = /^0x(?:[a-fA-F0-9]{2})*$/;

function validateSealedLeg(leg: CreateDealInput["legs"][number]): void {
  const fail = (msg: string): never => {
    throw new HttpError(400, `Leg ${leg.legIndex} sealedTerms ${msg}`);
  };
  const s = leg.sealedTerms as unknown as Record<string, unknown>;
  if (s === null || typeof s !== "object" || s.v !== 1 || !Array.isArray(s.groups)) {
    return fail("must be { v: 1, groups: [...] }");
  }
  if (Object.keys(leg.terms ?? {}).length > 0) {
    throw new HttpError(400, `Leg ${leg.legIndex} terms must be empty when sealedTerms is set`);
  }
  if (typeof leg.title !== "string" || leg.title.length > 200) {
    throw new HttpError(400, `Leg ${leg.legIndex} title must be at most 200 characters when sealedTerms is set`);
  }
  if (s.groups.length > MAX_SEALED_GROUPS) fail(`allow at most ${MAX_SEALED_GROUPS} groups`);
  const ids = new Set<string>();
  for (const g of s.groups as Array<Record<string, unknown>>) {
    if (g === null || typeof g !== "object") return fail("groups must be objects");
    if (typeof g.id !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(g.id) || ids.has(g.id)) {
      return fail("group ids must be unique, 1-32 characters of [A-Za-z0-9_-]");
    }
    ids.add(g.id);
    if (typeof g.ct !== "string" || !HEX_PATTERN.test(g.ct) || g.ct.length > MAX_SEALED_CT_HEX) {
      return fail("group ct must be hex within the size limit");
    }
    if (typeof g.iv !== "string" || !/^0x[a-fA-F0-9]{24}$/.test(g.iv)) {
      return fail("group iv must be 12 bytes of hex");
    }
    if (!Array.isArray(g.wraps) || g.wraps.length > MAX_SEALED_WRAPS_PER_GROUP) {
      return fail(`group wraps must be an array of at most ${MAX_SEALED_WRAPS_PER_GROUP}`);
    }
    for (const w of g.wraps as Array<Record<string, unknown>>) {
      if (
        w === null ||
        typeof w !== "object" ||
        typeof w.to !== "string" ||
        !EVM_ADDRESS_PATTERN.test(w.to) ||
        typeof w.wrap !== "string" ||
        !HEX_PATTERN.test(w.wrap) ||
        w.wrap.length > 2 + 2 * 256
      ) {
        return fail("wraps must be { to: address, wrap: hex }");
      }
    }
  }
}

/** Only the groups the viewer can open, each reduced to the viewer's own wrap. */
function sealedTermsForViewer(sealed: SealedTerms, viewerLower: string): SealedTerms {
  const groups: SealedGroup[] = [];
  for (const g of sealed.groups) {
    const mine = g.wraps.find((w) => w.to.toLowerCase() === viewerLower);
    if (mine) groups.push({ id: g.id, ct: g.ct, iv: g.iv, wraps: [mine] });
  }
  return { v: 1, groups };
}

export function validateDealInput(input: CreateDealInput): void {
  if (/^org:/i.test(input.dealId)) {
    throw new HttpError(400, "dealId prefix org: is reserved for organization records");
  }
  const legIndices = new Set<number>();
  for (const leg of input.legs) {
    if (legIndices.has(leg.legIndex)) throw new HttpError(400, "Duplicate legIndex in deal legs");
    legIndices.add(leg.legIndex);

    if (!AMOUNT_BASE_UNITS_PATTERN.test(leg.amountBaseUnits)) {
      throw new HttpError(400, `Leg ${leg.legIndex} amount must be a decimal integer in base units without leading zeros`);
    }
    if (BigInt(leg.amountBaseUnits) <= 0n) {
      throw new HttpError(400, "Leg amount must be positive 6-decimal base units");
    }
    if (!EVM_ADDRESS_PATTERN.test(leg.actorAddress ?? "")) {
      throw new HttpError(400, `Leg ${leg.legIndex} actorAddress must be a 0x-prefixed 20-byte address`);
    }
    const approvers = leg.approverAddresses ?? [];
    const observers = leg.observerAddresses ?? [];
    if (approvers.length > MAX_APPROVERS_PER_LEG) {
      throw new HttpError(400, `Leg ${leg.legIndex} allows at most ${MAX_APPROVERS_PER_LEG} approvers`);
    }
    if (observers.length > MAX_OBSERVERS_PER_LEG) {
      throw new HttpError(400, `Leg ${leg.legIndex} allows at most ${MAX_OBSERVERS_PER_LEG} observers`);
    }
    if (leg.sealedTerms !== undefined) validateSealedLeg(leg);
    if (!Number.isInteger(leg.approvalThreshold) || leg.approvalThreshold < 1 || leg.approvalThreshold > approvers.length) {
      throw new HttpError(400, `Leg ${leg.legIndex} approvalThreshold must be between 1 and the number of approvers`);
    }
    for (const addr of [...approvers, ...observers]) {
      if (!EVM_ADDRESS_PATTERN.test(addr)) {
        throw new HttpError(400, `Leg ${leg.legIndex} approver and observer addresses must be 0x-prefixed 20-byte addresses`);
      }
    }
  }
}

interface DealRow {
  deal_id: string;
  deal_id_bytes32: string;
  originator_address: string;
  originator_qie_id: string;
  deal_root: string;
  total_amount_base_units: string;
  expires_at: number;
  status: DealRecord["status"];
  created_at: string;
  deal_salt: string | null;
}

const DEAL_COLUMNS = `deal_id, deal_id_bytes32, originator_address, originator_qie_id, deal_root,
  total_amount_base_units, expires_at, status, created_at, deal_salt`;

/** SQLite and Postgres both report a unique-key violation with one of these messages. */
function isUniqueViolation(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: string } | null)?.code;
  return code === "23505" || /UNIQUE constraint failed|duplicate key value/i.test(message);
}

export interface CreateDealOptions {
  /**
   * Runs inside the creation transaction after the deal and its legs are written. Throwing rolls
   * the whole creation back. The x402 route uses it to consume the payment atomically with the deal.
   */
  beforeCommit?: (tx: DbClient) => Promise<void>;
}

export interface DealCreateResult {
  statusCode: number;
  body: Record<string, unknown>;
}

export class DealService {
  constructor(private readonly db: DbClient) {}

  /**
   * Read-only checks that run before compliance screening and before any audit write: input rules,
   * an idempotent replay (returns the stored response), and duplicate dealIds (409). Returns null
   * when the caller should continue. createDeal repeats the duplicate and idempotency checks inside
   * its transaction, so concurrent requests still cannot both pass.
   */
  async precheckCreate(
    input: CreateDealInput,
    originator: ApiKeyIdentity,
    idempotencyKey?: string,
    method = "POST",
    path = "/api/deals"
  ): Promise<DealCreateResult | null> {
    validateDealInput(input);
    if (input.dealSalt !== undefined && !isDealSalt(input.dealSalt)) {
      throw new HttpError(400, "dealSalt must be a 0x-prefixed 32-byte hex string");
    }
    const actorKey = originator.actorAddress.toLowerCase();
    const requestHash = keccak256(toUtf8Bytes(canonicalizeJson(input)));
    // A concurrent identical request may commit between two reads here. Looking again on a duplicate
    // turns that race into the stored replay (200) instead of a 409.
    const replayIfStored = async (): Promise<DealCreateResult | null> => {
      if (!idempotencyKey) return null;
      const existing = await this.db.get<{ request_hash: string; response_json: string }>(
        `SELECT request_hash, response_json FROM idempotency_keys
         WHERE actor_address = ? AND method = ? AND path = ? AND idempotency_key = ?`,
        [actorKey, method, path, idempotencyKey]
      );
      if (!existing) return null;
      if (existing.request_hash !== requestHash) {
        throw new HttpError(422, "Idempotency-Key reused with different payload");
      }
      return { statusCode: 200, body: JSON.parse(existing.response_json) as Record<string, unknown> };
    };

    const first = await replayIfStored();
    if (first) return first;
    const dup = await this.db.get<{ deal_id: string }>("SELECT deal_id FROM deals WHERE deal_id = ?", [input.dealId]);
    if (dup) {
      const replay = await replayIfStored();
      if (replay) return replay;
      throw new HttpError(409, "Deal already exists");
    }
    if (input.dealSalt !== undefined) {
      const dealIdBytes32 = computeDealId(originator.actorAddress, input.dealSalt.toLowerCase());
      const dupBytes32 = await this.db.get<{ deal_id: string }>(
        "SELECT deal_id FROM deals WHERE deal_id_bytes32 = ?",
        [dealIdBytes32]
      );
      if (dupBytes32) {
        const replay = await replayIfStored();
        if (replay) return replay;
        throw new HttpError(409, "Deal already exists for this creator and dealSalt");
      }
    }
    return null;
  }

  /**
   * Creates a deal. The idempotency lookup, duplicate checks, and all writes run in one
   * transaction, so concurrent requests with the same key or dealId cannot both pass the checks.
   */
  async createDeal(
    input: CreateDealInput,
    originator: ApiKeyIdentity,
    idempotencyKey?: string,
    method = "POST",
    path = "/api/deals",
    options: CreateDealOptions = {}
  ): Promise<DealCreateResult> {
    validateDealInput(input);
    const actorKey = originator.actorAddress.toLowerCase();
    const requestHash = keccak256(toUtf8Bytes(canonicalizeJson(input)));
    const dealSaltInput = input.dealSalt ?? randomDealSalt();
    if (!isDealSalt(dealSaltInput)) {
      throw new HttpError(400, "dealSalt must be a 0x-prefixed 32-byte hex string");
    }
    const dealSalt = dealSaltInput.toLowerCase();

    return this.db.transaction(async (tx) => {
      // Serialize concurrent creates of the same dealId or idempotency key (Postgres READ COMMITTED).
      await tx.lock(`deal:${input.dealId}`);
      if (idempotencyKey) {
        await tx.lock(`idem:${actorKey}:${method}:${path}:${idempotencyKey}`);
        const existing = await tx.get<{ request_hash: string; response_json: string }>(
          `SELECT request_hash, response_json FROM idempotency_keys
           WHERE actor_address = ? AND method = ? AND path = ? AND idempotency_key = ?`,
          [actorKey, method, path, idempotencyKey]
        );

        if (existing) {
          if (existing.request_hash !== requestHash) {
            throw new HttpError(422, "Idempotency-Key reused with different payload");
          }
          return { statusCode: 200, body: JSON.parse(existing.response_json) as Record<string, unknown> };
        }
      }

      const dup = await tx.get<{ deal_id: string }>("SELECT deal_id FROM deals WHERE deal_id = ?", [
        input.dealId,
      ]);
      if (dup) {
        throw new HttpError(409, "Deal already exists");
      }

      // dealIdBytes32 follows the on-chain rule: computeDealId(msg.sender, dealSalt).
      const dealIdBytes32 = computeDealId(originator.actorAddress, dealSalt);
      const dupBytes32 = await tx.get<{ deal_id: string }>(
        "SELECT deal_id FROM deals WHERE deal_id_bytes32 = ?",
        [dealIdBytes32]
      );
      if (dupBytes32) {
        throw new HttpError(409, "Deal already exists for this creator and dealSalt");
      }
      let totalAmount = 0n;

      const preparedLegs = input.legs.map((leg) => {
        const amt = BigInt(leg.amountBaseUnits);
        totalAmount += amt;
        // validateDealInput allows only canonical decimals, so the stored form equals the input.
        const amountBaseUnits = amt.toString();

        const stealthEnvelope = deriveStealthEnvelope(
          dealIdBytes32,
          leg.legIndex,
          leg.actorSpendingPubKey,
          amountBaseUnits
        );
        const merkleLeaf = computeLegLeaf(
          dealIdBytes32,
          leg.legIndex,
          stealthEnvelope.commitment,
          amt,
          leg.sealedTerms ? keccak256(toUtf8Bytes(canonicalizeJson(leg.sealedTerms))) : undefined
        );

        return { ...leg, amountBaseUnits, dealId: input.dealId, stealthEnvelope, merkleLeaf };
      });

      const { root: dealRoot, proofs } = buildDealMerkleTree(preparedLegs.map((l) => l.merkleLeaf));
      const storedLegs: StoredDealLeg[] = preparedLegs.map((leg, i) => ({
        ...leg,
        merkleProof: proofs[i],
        transferApprovals: [],
        declaredThreshold: leg.approvalThreshold,
      }));

      const createdAt = new Date().toISOString();
      const responseBody = {
        dealId: input.dealId,
        dealSalt,
        dealIdBytes32,
        dealRoot,
        totalAmountBaseUnits: totalAmount.toString(),
        expiresAt: input.expiresAt,
        status: "DRAFT",
        commitments: storedLegs.map((l) => l.stealthEnvelope.commitment),
        legThresholds: storedLegs.map((l) => l.approvalThreshold),
      };

      try {
        await tx.run(
          `INSERT INTO deals (deal_id, deal_id_bytes32, originator_address, originator_qie_id, deal_root, total_amount_base_units, expires_at, status, created_at, deal_salt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            input.dealId,
            dealIdBytes32,
            originator.actorAddress,
            originator.qieId,
            dealRoot,
            totalAmount.toString(),
            input.expiresAt,
            "DRAFT",
            createdAt,
            dealSalt,
          ]
        );
      } catch (err) {
        // Concurrent creates that pass the checks above still lose to the unique indexes.
        if (isUniqueViolation(err)) throw new HttpError(409, "Deal already exists");
        throw err;
      }

      for (const leg of storedLegs) {
        await tx.run(`INSERT INTO deal_legs (deal_id, leg_index, payload_json) VALUES (?, ?, ?)`, [
          input.dealId,
          leg.legIndex,
          JSON.stringify(leg),
        ]);
      }

      if (idempotencyKey) {
        await tx.run(
          `INSERT INTO idempotency_keys (actor_address, method, path, idempotency_key, request_hash, status_code, response_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            actorKey,
            method,
            path,
            idempotencyKey,
            requestHash,
            201,
            JSON.stringify(responseBody),
            createdAt,
          ]
        );
      }

      await tx.run(
        `INSERT INTO audit_events (deal_id, actor_address, action, detail_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        [input.dealId, originator.actorAddress, "DEAL_CREATED", JSON.stringify({ dealRoot }), createdAt]
      );

      if (options.beforeCommit) {
        await options.beforeCommit(tx);
      }

      return { statusCode: 201, body: responseBody };
    });
  }

  async getDealRecord(dealId: string): Promise<DealRecord> {
    const row = await this.db.get<DealRow>(`SELECT ${DEAL_COLUMNS} FROM deals WHERE deal_id = ?`, [dealId]);

    if (!row) throw new HttpError(404, "Deal not found");
    return {
      dealId: row.deal_id,
      dealIdBytes32: row.deal_id_bytes32,
      originatorAddress: row.originator_address,
      originatorQieId: row.originator_qie_id,
      dealRoot: row.deal_root,
      totalAmountBaseUnits: row.total_amount_base_units,
      expiresAt: Number(row.expires_at),
      status: row.status,
      createdAt: row.created_at,
      dealSalt: row.deal_salt ?? undefined,
    };
  }

  async getAllStoredLegs(dealId: string): Promise<StoredDealLeg[]> {
    const rows = await this.db.query<{ payload_json: string }>(
      `SELECT payload_json FROM deal_legs WHERE deal_id = ? ORDER BY leg_index ASC`,
      [dealId]
    );
    return rows.map((r) => JSON.parse(r.payload_json) as StoredDealLeg);
  }

  /**
   * Scoped view for the caller. A caller with no role in the deal gets the same 404 as a missing
   * deal, so the response does not reveal whether the dealId exists.
   */
  async getScopedView(dealId: string, viewer: ApiKeyIdentity): Promise<ScopedDealView> {
    const deal = await this.getDealRecord(dealId);
    const legs = await this.getAllStoredLegs(dealId);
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
      for (const [k, v] of Object.entries(leg.terms ?? {})) {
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
        declaredThreshold: leg.declaredThreshold ?? leg.approvalThreshold,
        transferApprovals: readTransferApprovals(leg),
        terms: projectedTerms,
        encryptedTermsBlob: leg.encryptedTermsBlob,
        ...(leg.sealedTerms ? { sealedTerms: sealedTermsForViewer(leg.sealedTerms, viewerLower) } : {}),
        stealthEnvelope: isActor ? leg.stealthEnvelope : undefined,
        merkleLeaf: leg.merkleLeaf,
        merkleProof: leg.merkleProof,
        settledTxHash: leg.settledTxHash,
      });
    }

    if (scopedLegs.length === 0) {
      throw new HttpError(404, "Deal not found");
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

  async listDealsForActor(
    viewer: ApiKeyIdentity,
    statusFilter?: string,
    limit: number = 20,
    offset: number = 0
  ): Promise<{ deals: DealRecord[]; total: number }> {
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const safeOffset = Math.max(0, offset);

    const rows = statusFilter
      ? await this.db.query<DealRow>(
          `SELECT ${DEAL_COLUMNS} FROM deals WHERE status = ? ORDER BY created_at DESC`,
          [statusFilter]
        )
      : await this.db.query<DealRow>(`SELECT ${DEAL_COLUMNS} FROM deals ORDER BY created_at DESC`);

    const viewerLower = viewer.actorAddress.toLowerCase();
    const authorized: DealRecord[] = [];

    for (const row of rows) {
      const dealId = row.deal_id;
      const isOrig = row.originator_address.toLowerCase() === viewerLower;
      let hasLegAccess = isOrig;
      if (!hasLegAccess) {
        const legs = await this.getAllStoredLegs(dealId);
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
          dealIdBytes32: row.deal_id_bytes32,
          originatorAddress: row.originator_address,
          originatorQieId: row.originator_qie_id,
          dealRoot: row.deal_root,
          totalAmountBaseUnits: isOrig ? row.total_amount_base_units : "REDACTED",
          expiresAt: Number(row.expires_at),
          status: row.status,
          createdAt: row.created_at,
        });
      }
    }

    return {
      deals: authorized.slice(safeOffset, safeOffset + safeLimit),
      total: authorized.length,
    };
  }
}
