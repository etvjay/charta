import type { SqliteDb } from "../db/sqlite.js";
import type { IQiePassAdapter } from "../adapters/qiePassAdapter.js";
import type { ApiKeyIdentity, CreateDealInput } from "../domain/types.js";
import { DealService, HttpError } from "./dealService.js";

export interface CompliancePolicy {
  maxDealAmountBaseUnits?: string;
  requireKycAboveBaseUnits?: string;
  travelRuleThresholdBaseUnits?: string;
  blockedAddresses?: string[];
}

export interface AuditEventRecord {
  id: number;
  dealId: string;
  actorAddress: string;
  action: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface ComplianceVerdict {
  passed: boolean;
  kycChecked: boolean;
  travelRuleTriggered: boolean;
  totalAmountBaseUnits: string;
  checkedParticipants: string[];
  reason?: string;
}

export class ComplianceService {
  private readonly blockedSet: Set<string>;

  constructor(
    private readonly db: SqliteDb,
    private readonly policy: CompliancePolicy = {}
  ) {
    this.blockedSet = new Set((policy.blockedAddresses ?? []).map((a) => a.toLowerCase()));
  }

  recordAuditEvent(
    dealId: string,
    actorAddress: string,
    action: string,
    detail: Record<string, unknown> = {}
  ): void {
    this.db
      .prepare(
        `INSERT INTO audit_events (deal_id, actor_address, action, detail_json, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(dealId, actorAddress, action, JSON.stringify(detail), new Date().toISOString());
  }

  async evaluateDealCompliance(
    input: CreateDealInput,
    originatorAddress: string,
    qiePassAdapter?: IQiePassAdapter
  ): Promise<ComplianceVerdict> {
    let total = 0n;
    const participants = new Set<string>([originatorAddress]);
    for (const leg of input.legs) {
      total += BigInt(leg.amountBaseUnits);
      participants.add(leg.actorAddress);
      for (const a of leg.approverAddresses) participants.add(a);
      for (const o of leg.observerAddresses) participants.add(o);
    }

    const checkedParticipants = [...participants];
    for (const addr of checkedParticipants) {
      if (this.blockedSet.has(addr.toLowerCase())) {
        const verdict: ComplianceVerdict = {
          passed: false,
          kycChecked: false,
          travelRuleTriggered: false,
          totalAmountBaseUnits: total.toString(),
          checkedParticipants,
          reason: `Participant ${addr} is on the compliance denylist`,
        };
        this.recordAuditEvent(input.dealId, originatorAddress, "COMPLIANCE_DENYLIST_HIT", {
          blockedAddress: addr,
        });
        return verdict;
      }
    }

    if (
      this.policy.maxDealAmountBaseUnits &&
      total > BigInt(this.policy.maxDealAmountBaseUnits)
    ) {
      this.recordAuditEvent(input.dealId, originatorAddress, "COMPLIANCE_CAP_EXCEEDED", {
        totalAmountBaseUnits: total.toString(),
        maxDealAmountBaseUnits: this.policy.maxDealAmountBaseUnits,
      });
      return {
        passed: false,
        kycChecked: false,
        travelRuleTriggered: true,
        totalAmountBaseUnits: total.toString(),
        checkedParticipants,
        reason: `Deal total ${total.toString()} exceeds policy cap ${this.policy.maxDealAmountBaseUnits}`,
      };
    }

    const travelRuleThreshold = BigInt(this.policy.travelRuleThresholdBaseUnits ?? "1000000000"); // 1,000 QUSDC
    const travelRuleTriggered = total >= travelRuleThreshold;

    const kycThresholdExceeded =
      this.policy.requireKycAboveBaseUnits !== undefined &&
      total >= BigInt(this.policy.requireKycAboveBaseUnits);
    const mustVerifyKyc = Boolean(input.requireVerifiedKyc) || kycThresholdExceeded;

    if (mustVerifyKyc) {
      if (!qiePassAdapter) {
        throw new HttpError(503, "QIE Pass KYC adapter not configured");
      }
      for (const addr of checkedParticipants) {
        const ok = await qiePassAdapter.isVerified(addr);
        if (!ok) {
          this.recordAuditEvent(input.dealId, originatorAddress, "COMPLIANCE_KYC_FAILED", {
            unverifiedAddress: addr,
          });
          return {
            passed: false,
            kycChecked: true,
            travelRuleTriggered,
            totalAmountBaseUnits: total.toString(),
            checkedParticipants,
            reason: `Participant ${addr} lacks verified QIE Pass KYC attestation`,
          };
        }
      }
    }

    this.recordAuditEvent(input.dealId, originatorAddress, "COMPLIANCE_SCREENING_PASSED", {
      kycChecked: mustVerifyKyc,
      travelRuleTriggered,
      participantCount: checkedParticipants.length,
    });

    return {
      passed: true,
      kycChecked: mustVerifyKyc,
      travelRuleTriggered,
      totalAmountBaseUnits: total.toString(),
      checkedParticipants,
    };
  }

  getAuditTrail(dealId: string, isOriginator = true): AuditEventRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, deal_id, actor_address, action, detail_json, created_at
         FROM audit_events WHERE deal_id = ? ORDER BY id ASC`
      )
      .all(dealId) as Array<{
      id: number;
      deal_id: string;
      actor_address: string;
      action: string;
      detail_json: string;
      created_at: string;
    }>;

    const SENSITIVE_KEYS = new Set([
      "totalAmountBaseUnits",
      "participantCount",
      "travelRuleTriggered",
      "blockedAddress",
      "unverifiedAddress",
      "legCount",
    ]);

    return rows.map((r) => {
      const parsedDetail = JSON.parse(r.detail_json) as Record<string, unknown>;
      const detail = isOriginator
        ? parsedDetail
        : Object.fromEntries(
            Object.entries(parsedDetail).filter(([k]) => !SENSITIVE_KEYS.has(k))
          );
      return {
        id: r.id,
        dealId: r.deal_id,
        actorAddress: isOriginator ? r.actor_address : "REDACTED",
        action: r.action,
        detail,
        createdAt: r.created_at,
      };
    });
  }

  generateComplianceReport(
    dealId: string,
    viewer: ApiKeyIdentity,
    dealService: DealService
  ): Record<string, unknown> {
    const view = dealService.getScopedView(dealId, viewer);
    const deal = dealService.getDealRecord(dealId);
    const isOriginator =
      deal.originatorAddress.toLowerCase() === viewer.actorAddress.toLowerCase();
    const auditTrail = this.getAuditTrail(dealId, isOriginator);

    return {
      reportVersion: "charta-compliance-v1",
      generatedAt: new Date().toISOString(),
      dealId: deal.dealId,
      dealIdBytes32: deal.dealIdBytes32,
      dealRoot: deal.dealRoot,
      status: deal.status,
      expiresAt: deal.expiresAt,
      viewerAddress: viewer.actorAddress,
      viewerQieId: viewer.qieId,
      totalAmountBaseUnits: isOriginator ? deal.totalAmountBaseUnits : "REDACTED",
      authorizedLegs: view.legs.map((l) => ({
        legIndex: l.legIndex,
        role: l.role,
        actorQieId: l.actorQieId ?? null,
        amountBaseUnits: l.amountBaseUnits,
        approvalThreshold: l.approvalThreshold,
        approvedByCount: l.approvedBy.length,
        settledTxHash: l.settledTxHash ?? null,
      })),
      auditTrail,
    };
  }
}
