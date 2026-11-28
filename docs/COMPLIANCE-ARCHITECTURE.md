# Charta Compliance Architecture

Charta reconciles **commercial confidentiality** (counterparties cannot see each other's margins or unrelated legs) with **enterprise & regulatory compliance** (sanctions screening, QIE Pass KYC, FATF Travel Rule, immutable audit logs, and verifiable settlement receipts).

---

## 1. Four-Layer Compliance Model

1. **Pre-Deal Policy Screening (`ComplianceService`)**
   - **Sanctions / Denylist**: Rejects any deal where the originator or any leg actor, approver, or observer matches `CompliancePolicy.blockedAddresses` (`403` + `COMPLIANCE_DENYLIST_HIT`).
   - **Amount Caps & FATF Travel Rule**: Enforces `maxDealAmountBaseUnits` and sets `travelRuleTriggered = true` when deal total meets or exceeds `travelRuleThresholdBaseUnits` (default `1,000 QUSDC`).
   - **QIE Pass KYC Gate**: When `requireVerifiedKyc: true` OR deal total meets/exceeds `requireKycAboveBaseUnits`, verifies **all** participants (originator, actors, approvers, observers) via `IQiePassAdapter` (HMAC Partner API or on-chain SBT `isVerified`/`balanceOf`).

2. **On-Chain Scoped Authority (`ConfidentialDealVault.sol`)**
   - Every mandate binds `(dealId, actor, legMask, maxAmount, expiresAt, revoked)`.
   - Legs enforce per-transfer approval thresholds on chain. Each approver calls `approveTransfer` for one exact transfer digest, and a transfer executes only after its digest reaches the leg threshold.
   - Originators can revoke mandates on-chain instantaneously (`revokeMandate`) prior to settlement.

3. **Append-Only Audit Trail (`audit_events`)**
   - Records `BUSINESS_ESTABLISHED`, `COMPLIANCE_SCREENING_PASSED`, `COMPLIANCE_DENYLIST_HIT`, `COMPLIANCE_KYC_FAILED`, `DEAL_CREATED`, `DEAL_CREATED_PAIN001`, `DEAL_CREATED_X402`, and `DEAL_CANCELLED`.

4. **Scoped Auditor & Regulator Dossiers**
   - `GET /api/compliance/deals/:id/audit-trail` and `GET /api/compliance/deals/:id/report` generate structured JSON dossiers (`charta-compliance-v1`) scoped to authorized participants (`ORIGINATOR`, `AUDITOR`, `OBSERVER`), redacting `totalAmountBaseUnits` for non-originators while preserving full settlement `txHash`es and audit events.
   - `GET /api/deals/:id/receipt?legIndex=N&format=xml` exports ISO 20022 `camt.054.001.08` XML with Merkle inclusion proof for ERP & tax reconciliation.
