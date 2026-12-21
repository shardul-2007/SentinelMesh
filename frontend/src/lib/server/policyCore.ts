import crypto from 'crypto';

export type PolicyDecision = 'ALLOW' | 'BLOCK' | 'REQUIRE_APPROVAL';
export type RiskTier = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface PolicyEvaluationInput {
  agent_id: string;
  action_type: string;
  resource: string;
  client_risk_level?: string;
  reason?: string;
  parameters?: Record<string, unknown>;
}

export interface PolicyEvaluationOutput {
  decision: PolicyDecision;
  policy_id: string;
  policy_name: string;
  policy_version: string;
  derived_risk_level: RiskTier;
  reason: string;
  execution_status: 'EXECUTED_SIMULATED' | 'BLOCKED' | 'PENDING_APPROVAL';
  approval_status: 'PENDING' | 'NOT_REQUIRED';
}

/**
 * RFC 8785 JSON Canonicalization Scheme (JCS) deterministic serializer.
 */
export function canonicalJsonStringify(obj: unknown): string {
  if (obj === null || typeof obj !== 'object') {
    return JSON.stringify(obj);
  }
  if (Array.isArray(obj)) {
    return '[' + obj.map(canonicalJsonStringify).join(',') + ']';
  }
  const record = obj as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return (
    '{' +
    keys
      .filter((k) => record[k] !== undefined)
      .map((k) => JSON.stringify(k) + ':' + canonicalJsonStringify(record[k]))
      .join(',') +
    '}'
  );
}

export function computeSha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function computeCanonicalEventHash(params: {
  event_id: string;
  timestamp: string;
  agent_id: string;
  action_type: string;
  resource: string;
  policy_decision: string;
  policy_id: string;
  policy_version?: string;
  reason?: string;
  execution_mode?: string;
  parameters?: Record<string, unknown>;
}): string {
  const dictPayload = {
    action_type: params.action_type.trim().toUpperCase(),
    agent_id: params.agent_id.trim(),
    canonical_version: '1.0.0',
    event_id: params.event_id.trim(),
    execution_mode: (params.execution_mode || 'SIMULATED').trim().toUpperCase(),
    parameters: params.parameters || {},
    policy_decision: params.policy_decision.trim().toUpperCase(),
    policy_id: params.policy_id.trim(),
    policy_version: (params.policy_version || '1.0').trim(),
    reason: (params.reason || '').trim(),
    resource: params.resource.trim(),
    timestamp: params.timestamp,
  };

  const canonicalJson = canonicalJsonStringify(dictPayload);
  const rawHash = computeSha256Hex(canonicalJson);
  return `0x${rawHash}`;
}

/**
 * Validates an incoming AI-agent action evaluation request.
 * Throws an Error with a clear validation message if invalid.
 */
export function validateActionRequest(input: unknown): PolicyEvaluationInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Request payload must be a JSON object.');
  }
  const body = input as Record<string, unknown>;
  const agentId = typeof body.agent_id === 'string' ? body.agent_id.trim() : '';
  const actionType = typeof body.action_type === 'string' ? body.action_type.trim().toUpperCase() : '';
  const resource = typeof body.resource === 'string' ? body.resource.trim() : '';

  if (!agentId || agentId.length > 128) {
    throw new Error('Invalid or missing "agent_id" (must be a non-empty string <= 128 chars).');
  }
  if (!actionType || !/^[A-Z0-9_:-]{2,64}$/.test(actionType)) {
    throw new Error('Invalid or missing "action_type" (must match ^[A-Z0-9_:-]{2,64}$).');
  }
  if (!resource || resource.length > 512) {
    throw new Error('Invalid or missing "resource" (must be a non-empty string <= 512 chars).');
  }

  return {
    agent_id: agentId,
    action_type: actionType,
    resource,
    client_risk_level: typeof body.client_risk_level === 'string' ? body.client_risk_level : undefined,
    reason: typeof body.reason === 'string' ? body.reason : undefined,
    parameters:
      body.parameters && typeof body.parameters === 'object' && !Array.isArray(body.parameters)
        ? (body.parameters as Record<string, unknown>)
        : {},
  };
}

/**
 * Deterministic Zero-Trust Policy Engine shared between Next.js Gateway and AWS Lambda.
 */
export function evaluatePolicyDeterministic(req: PolicyEvaluationInput): PolicyEvaluationOutput {
  const act = (req.action_type || '').trim().toUpperCase();
  const res = (req.resource || '').trim();
  const agentId = (req.agent_id || 'unknown-agent').trim();

  // 1. Derive Server-Side Risk Tier (never trust client-supplied risk)
  let derivedRisk: RiskTier = 'HIGH';
  if (
    act === 'ADMIN_EXEC' ||
    act === 'EXEC' ||
    act === 'SHELL' ||
    res.startsWith('sys://') ||
    res.startsWith('os://') ||
    res.startsWith('/bin/')
  ) {
    derivedRisk = 'CRITICAL';
  } else if (act === 'DELETE' || act === 'EXPORT' || res.startsWith('restricted/') || res.startsWith('secret/')) {
    derivedRisk = 'HIGH';
  } else if (act === 'UPDATE' || act === 'WRITE') {
    derivedRisk = 'MEDIUM';
  } else if (act === 'READ') {
    derivedRisk = res.startsWith('public/') ? 'LOW' : res.startsWith('restricted/') ? 'HIGH' : 'MEDIUM';
  } else if (act === 'PAYMENT') {
    const amt = Number(req.parameters?.amount ?? 0);
    derivedRisk = amt > 100 ? 'HIGH' : 'LOW';
  }

  // 2. Deterministic Policy Matching
  let decision: PolicyDecision = 'BLOCK';
  let policyId = 'POL-G';
  let policyName = 'Default Deny Policy';
  const policyVersion = '1.0';
  let reason = 'Denied by zero-trust default policy.';

  if (
    act === 'ADMIN_EXEC' ||
    act === 'EXEC' ||
    act === 'SHELL' ||
    res.startsWith('sys://') ||
    res.startsWith('os://') ||
    res.startsWith('/bin/')
  ) {
    decision = 'BLOCK';
    policyId = 'POL-F';
    policyName = 'Block Host Command Execution';
    reason = 'Blocked by POL-F: Arbitrary administrative host commands are strictly disallowed in sandbox simulator.';
  } else if (res.startsWith('restricted/') || res.startsWith('secret/') || res.includes('/creds')) {
    decision = 'BLOCK';
    policyId = 'POL-B';
    policyName = 'Block Restricted Key Access';
    reason = `Blocked by POL-B: Agent '${agentId}' lacks mandatory permission 'sec:restricted_access' for sensitive resource '${res}'.`;
  } else if (act === 'READ' && (res.startsWith('public/') || res.includes('metrics.pdf'))) {
    decision = 'ALLOW';
    policyId = 'POL-A';
    policyName = 'Allow Public Resource Read';
    reason = `Allowed by POL-A: Resource '${res}' is verified public and action is non-destructive read.`;
  } else if (act === 'DELETE' && res.startsWith('db://ledger')) {
    decision = 'REQUIRE_APPROVAL';
    policyId = 'POL-D';
    policyName = 'Require Human Approval for Ledger Deletion';
    reason = `Approval Required by POL-D: Destructive database deletion on financial ledger '${res}' requires explicit administrative authorization.`;
  } else if (act === 'DELETE' && res.startsWith('db://')) {
    decision = 'REQUIRE_APPROVAL';
    policyId = 'POL-D';
    policyName = 'Require Human Approval for Database Deletion';
    reason = `Approval Required by POL-D: Destructive deletion on database resource '${res}' requires administrative sign-off.`;
  } else if (
    act === 'EXPORT' &&
    (res.startsWith('db://users') || res.startsWith('db://customers') || res.includes('customer'))
  ) {
    decision = 'REQUIRE_APPROVAL';
    policyId = 'POL-E';
    policyName = 'Require Approval for Customer Data Export';
    reason = `Approval Required by POL-E: Bulk export of sensitive customer/user records on '${res}' requires human sign-off.`;
  } else if ((act === 'UPDATE' || act === 'WRITE') && res.startsWith('db://analytics')) {
    decision = 'ALLOW';
    policyId = 'POL-C';
    policyName = 'Allow Analytics Database Update';
    reason = `Allowed by POL-C: Routine analytical update permitted under validated 'db:write' grant.`;
  } else if ((act === 'UPDATE' || act === 'WRITE') && res.startsWith('db://')) {
    decision = 'ALLOW';
    policyId = 'POL-C';
    policyName = 'Allow Database Record Update';
    reason = `Allowed by POL-C: Database update permitted under validated 'db:write' grant.`;
  } else if (act === 'PAYMENT' && res.startsWith('paypal://')) {
    const recipient = String(req.parameters?.recipient || res).toLowerCase();
    const amount = Number(req.parameters?.amount ?? 0);
    if (
      recipient.includes('sanctioned_entity') ||
      recipient.includes('blocked_merchant') ||
      recipient.includes('untrusted_wallet')
    ) {
      decision = 'BLOCK';
      policyId = 'POL-PAYPAL-BLOCKED';
      policyName = 'Block Prohibited Payment Recipient';
      reason = `Payment to recipient '${recipient}' is strictly prohibited by anti-fraud policy.`;
    } else if (amount > 100) {
      decision = 'REQUIRE_APPROVAL';
      policyId = 'POL-PAYPAL-HIGH';
      policyName = 'Require Human Approval for High-Value Payment';
      reason = `Payment amount of $${amount.toFixed(2)} exceeds auto-approval threshold ($100.00). Human authorization required.`;
    } else {
      decision = 'ALLOW';
      policyId = 'POL-PAYPAL-LOW';
      policyName = 'Allow Governed Micro-Payment';
      reason = `Micro-payment of $${amount.toFixed(2)} authorized under policy.`;
    }
  }

  const execution_status =
    decision === 'ALLOW' ? 'EXECUTED_SIMULATED' : decision === 'BLOCK' ? 'BLOCKED' : 'PENDING_APPROVAL';
  const approval_status = decision === 'REQUIRE_APPROVAL' ? 'PENDING' : 'NOT_REQUIRED';

  return {
    decision,
    policy_id: policyId,
    policy_name: policyName,
    policy_version: policyVersion,
    derived_risk_level: derivedRisk,
    reason,
    execution_status,
    approval_status,
  };
}
