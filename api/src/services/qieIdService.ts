import type { DbClient } from "../db/client.js";
import type { CreateDealInput, DealLegInput } from "../domain/types.js";
import { HttpError } from "./dealService.js";

export interface QieBusinessProfile {
  qieId: string;
  actorAddress: string;
  legalName: string;
  jurisdiction: string;
  spendingPubKey: string;
  kycVerified: boolean;
  /** Set when an operator verifies the QIE ID. Null until then. A deal leg that names this QIE ID needs it. */
  operatorVerifiedAt: string | null;
  createdAt: string;
}

const QIE_ID_RE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]\.qie$/;

/** The vault addresses legs by legIndex 0..254 and a deal holds at most 255 legs. */
export const MAX_DEAL_LEGS = 255;
export const MAX_LEG_INDEX = 254;

/**
 * Shared leg bounds for every deal-creation path (JSON, pain.001, x402). Runs before any compliance or
 * audit write, so an out-of-range deal is rejected with no rows written.
 */
export function assertDealLegBounds(legs: ReadonlyArray<{ legIndex: number }>): void {
  if (legs.length < 1 || legs.length > MAX_DEAL_LEGS) {
    throw new HttpError(400, `A deal must have 1 to ${MAX_DEAL_LEGS} legs`);
  }
  for (const leg of legs) {
    if (!Number.isInteger(leg.legIndex) || leg.legIndex < 0 || leg.legIndex > MAX_LEG_INDEX) {
      throw new HttpError(400, `legIndex must be an integer between 0 and ${MAX_LEG_INDEX}`);
    }
  }
}

export class QieIdService {
  constructor(private readonly db: DbClient) {}

  async establishBusiness(input: {
    qieId: string;
    actorAddress: string;
    legalName: string;
    jurisdiction: string;
    spendingPubKey: string;
    kycVerified?: boolean;
  }): Promise<QieBusinessProfile> {
    const normalizedId = input.qieId.trim().toLowerCase();
    if (!QIE_ID_RE.test(normalizedId)) {
      throw new HttpError(400, "Invalid .qie ID format (expected e.g. acme.qie)");
    }

    const existing = await this.resolveQieId(normalizedId);
    if (existing && existing.actorAddress.toLowerCase() !== input.actorAddress.toLowerCase()) {
      throw new HttpError(409, `QIE ID ${normalizedId} is already bound to another address`);
    }

    const createdAt = existing?.createdAt ?? new Date().toISOString();
    const kycVerified = Boolean(input.kycVerified ?? existing?.kycVerified ?? false);

    // A change to legal name, jurisdiction, or spending key clears operator verification in the same
    // statement. Re-establishing with identical values keeps it. The comparison reads the stored row,
    // so the check and the write cannot interleave with a concurrent update.
    // The conflict branch only updates when the stored actor is the caller. Two first-time calls for the same
    // name can both pass the read above; the loser's write is then a no-op and the re-read below rejects it.
    await this.db.run(
      `INSERT INTO qie_businesses (qie_id, actor_address, legal_name, jurisdiction, spending_pub_key, kyc_verified, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(qie_id) DO UPDATE SET
         operator_verified_at = CASE
           WHEN qie_businesses.legal_name = excluded.legal_name
             AND qie_businesses.jurisdiction = excluded.jurisdiction
             AND qie_businesses.spending_pub_key = excluded.spending_pub_key
           THEN qie_businesses.operator_verified_at
           ELSE NULL
         END,
         legal_name = excluded.legal_name,
         jurisdiction = excluded.jurisdiction,
         spending_pub_key = excluded.spending_pub_key,
         kyc_verified = excluded.kyc_verified
       WHERE LOWER(qie_businesses.actor_address) = LOWER(excluded.actor_address)`,
      [
        normalizedId,
        input.actorAddress,
        input.legalName.trim(),
        input.jurisdiction.trim().toUpperCase(),
        input.spendingPubKey,
        kycVerified ? 1 : 0,
        createdAt,
      ]
    );

    const profile = await this.resolveQieId(normalizedId);
    if (!profile) throw new Error("QIE ID profile missing after establish");
    if (profile.actorAddress.toLowerCase() !== input.actorAddress.toLowerCase()) {
      throw new HttpError(409, `QIE ID ${normalizedId} is already bound to another address`);
    }
    return profile;
  }

  /**
   * Operator verification of an established QIE ID. Sets operator_verified_at to now when it is null and
   * keeps the original timestamp otherwise. The route checks that the caller is an authorized verifier and
   * writes the audit row. verifierAddress identifies the verifier for that audit row.
   */
  async verifyBusiness(qieId: string, verifierAddress: string): Promise<QieBusinessProfile> {
    const normalizedId = qieId.trim().toLowerCase();
    const existing = await this.resolveQieId(normalizedId);
    if (!existing) {
      throw new HttpError(404, "QIE ID not established");
    }
    // A verifier cannot verify a name its own address established. The actor of a name never changes (see establishBusiness).
    if (existing.actorAddress.toLowerCase() === verifierAddress.toLowerCase()) {
      throw new HttpError(403, "Verifiers cannot verify their own QIE ID");
    }
    await this.db.run(
      "UPDATE qie_businesses SET operator_verified_at = COALESCE(operator_verified_at, ?) WHERE qie_id = ?",
      [new Date().toISOString(), normalizedId]
    );
    const profile = await this.resolveQieId(normalizedId);
    if (!profile) throw new HttpError(404, "QIE ID not established");
    return profile;
  }

  async resolveQieId(qieId: string): Promise<QieBusinessProfile | null> {
    const row = await this.db.get<{
      qie_id: string;
      actor_address: string;
      legal_name: string;
      jurisdiction: string;
      spending_pub_key: string;
      kyc_verified: number;
      operator_verified_at: string | null;
      created_at: string;
    }>(
      `SELECT qie_id, actor_address, legal_name, jurisdiction, spending_pub_key, kyc_verified, operator_verified_at, created_at
       FROM qie_businesses WHERE qie_id = ?`,
      [qieId.trim().toLowerCase()]
    );

    if (!row) return null;
    return {
      qieId: row.qie_id,
      actorAddress: row.actor_address,
      legalName: row.legal_name,
      jurisdiction: row.jurisdiction,
      spendingPubKey: row.spending_pub_key,
      kycVerified: Number(row.kyc_verified) === 1,
      operatorVerifiedAt: row.operator_verified_at ?? null,
      createdAt: row.created_at,
    };
  }

  /**
   * Resolves legs and enforces the leg bounds first. A leg that names `actorQieId` must name an established ID
   * that is operator-verified. Only verified IDs receive payouts, so an unregistered or unverified name is rejected
   * even when the leg also gives an explicit actorAddress or actorSpendingPubKey. A verified ID's explicit values
   * must match the registration. Legs without actorQieId need an explicit actorAddress and actorSpendingPubKey.
   */
  async resolveDealLegs(input: CreateDealInput): Promise<CreateDealInput> {
    assertDealLegBounds(input.legs);
    const resolvedLegs: DealLegInput[] = [];
    for (const leg of input.legs) {
      let actorAddress = leg.actorAddress;
      let actorSpendingPubKey = leg.actorSpendingPubKey;

      if (leg.actorQieId) {
        const profile = await this.resolveQieId(leg.actorQieId);
        if (!profile || profile.operatorVerifiedAt === null) {
          throw new HttpError(400, `QIE ID ${leg.actorQieId.trim().toLowerCase()} is not established and operator-verified`);
        }
        if (actorAddress && actorAddress.toLowerCase() !== profile.actorAddress.toLowerCase()) {
          throw new HttpError(400, `Leg ${leg.legIndex} actorAddress does not match registered ${leg.actorQieId}`);
        }
        if (
          actorSpendingPubKey &&
          actorSpendingPubKey.toLowerCase() !== profile.spendingPubKey.toLowerCase()
        ) {
          throw new HttpError(400, `Leg ${leg.legIndex} actorSpendingPubKey does not match registered ${leg.actorQieId}`);
        }
        actorAddress = actorAddress || profile.actorAddress;
        actorSpendingPubKey = actorSpendingPubKey || profile.spendingPubKey;
      }

      if (!actorAddress || !/^0x[a-fA-F0-9]{40}$/.test(actorAddress)) {
        throw new HttpError(400, `Leg ${leg.legIndex} requires valid actorAddress or registered actorQieId`);
      }
      if (!actorSpendingPubKey || !/^0x[a-fA-F0-9]{66,130}$/.test(actorSpendingPubKey)) {
        throw new HttpError(400, `Leg ${leg.legIndex} requires valid actorSpendingPubKey or registered actorQieId`);
      }

      resolvedLegs.push({ ...leg, actorAddress, actorSpendingPubKey });
    }

    return { ...input, legs: resolvedLegs };
  }
}
