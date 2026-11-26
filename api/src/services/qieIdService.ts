import type { SqliteDb } from "../db/sqlite.js";
import type { CreateDealInput, DealLegInput } from "../domain/types.js";
import { HttpError } from "./dealService.js";

export interface QieBusinessProfile {
  qieId: string;
  actorAddress: string;
  legalName: string;
  jurisdiction: string;
  spendingPubKey: string;
  kycVerified: boolean;
  createdAt: string;
}

const QIE_ID_RE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]\.qie$/;

export class QieIdService {
  constructor(private readonly db: SqliteDb) {}

  establishBusiness(input: {
    qieId: string;
    actorAddress: string;
    legalName: string;
    jurisdiction: string;
    spendingPubKey: string;
    kycVerified?: boolean;
  }): QieBusinessProfile {
    const normalizedId = input.qieId.trim().toLowerCase();
    if (!QIE_ID_RE.test(normalizedId)) {
      throw new HttpError(400, "Invalid .qie ID format (expected e.g. acme.qie)");
    }

    const existing = this.resolveQieId(normalizedId);
    if (existing && existing.actorAddress.toLowerCase() !== input.actorAddress.toLowerCase()) {
      throw new HttpError(409, `QIE ID ${normalizedId} is already bound to another address`);
    }

    const createdAt = existing?.createdAt ?? new Date().toISOString();
    const kycVerified = Boolean(input.kycVerified ?? existing?.kycVerified ?? false);

    this.db
      .prepare(
        `INSERT INTO qie_businesses (qie_id, actor_address, legal_name, jurisdiction, spending_pub_key, kyc_verified, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(qie_id) DO UPDATE SET
           legal_name = excluded.legal_name,
           jurisdiction = excluded.jurisdiction,
           spending_pub_key = excluded.spending_pub_key,
           kyc_verified = excluded.kyc_verified`
      )
      .run(
        normalizedId,
        input.actorAddress,
        input.legalName.trim(),
        input.jurisdiction.trim().toUpperCase(),
        input.spendingPubKey,
        kycVerified ? 1 : 0,
        createdAt
      );

    return {
      qieId: normalizedId,
      actorAddress: input.actorAddress,
      legalName: input.legalName.trim(),
      jurisdiction: input.jurisdiction.trim().toUpperCase(),
      spendingPubKey: input.spendingPubKey,
      kycVerified,
      createdAt,
    };
  }

  resolveQieId(qieId: string): QieBusinessProfile | null {
    const row = this.db
      .prepare(
        `SELECT qie_id, actor_address, legal_name, jurisdiction, spending_pub_key, kyc_verified, created_at
         FROM qie_businesses WHERE qie_id = ?`
      )
      .get(qieId.trim().toLowerCase()) as
      | {
          qie_id: string;
          actor_address: string;
          legal_name: string;
          jurisdiction: string;
          spending_pub_key: string;
          kyc_verified: number;
          created_at: string;
        }
      | undefined;

    if (!row) return null;
    return {
      qieId: row.qie_id,
      actorAddress: row.actor_address,
      legalName: row.legal_name,
      jurisdiction: row.jurisdiction,
      spendingPubKey: row.spending_pub_key,
      kycVerified: row.kyc_verified === 1,
      createdAt: row.created_at,
    };
  }

  /**
   * Resolves legs that specify `actorQieId` without explicit `actorAddress` or `actorSpendingPubKey`.
   */
  resolveDealLegs(input: CreateDealInput): CreateDealInput {
    const resolvedLegs: DealLegInput[] = input.legs.map((leg) => {
      let actorAddress = leg.actorAddress;
      let actorSpendingPubKey = leg.actorSpendingPubKey;

      if (leg.actorQieId) {
        const profile = this.resolveQieId(leg.actorQieId);
        if (profile) {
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
        } else if (!actorAddress || !actorSpendingPubKey) {
          throw new HttpError(400, `Unregistered actorQieId: ${leg.actorQieId}`);
        }
      }

      if (!actorAddress || !/^0x[a-fA-F0-9]{40}$/.test(actorAddress)) {
        throw new HttpError(400, `Leg ${leg.legIndex} requires valid actorAddress or registered actorQieId`);
      }
      if (!actorSpendingPubKey || !/^0x[a-fA-F0-9]{66,130}$/.test(actorSpendingPubKey)) {
        throw new HttpError(400, `Leg ${leg.legIndex} requires valid actorSpendingPubKey or registered actorQieId`);
      }

      return { ...leg, actorAddress, actorSpendingPubKey };
    });

    return { ...input, legs: resolvedLegs };
  }
}
