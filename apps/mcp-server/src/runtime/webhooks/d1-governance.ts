/**
 * RADARMatrix D1 Governance Store (directive: Phase D — Integration Gateway
 * and Project Binding persistence).
 *
 * Persists Integration Gateway lifecycle state, assignments and audit, and
 * Project Binding records, validation reports and audit. In-memory Maps are
 * no longer the production source of truth.
 *
 * Credential VALUES are never stored — only env-var names (credentialRefs).
 */

import type { D1Binding } from "./d1-event-store.ts";

export function createD1GovernanceStore(db: D1Binding, { now = () => new Date() }: { now?: () => Date } = {}) {
  async function run(sql: string, ...values: unknown[]): Promise<void> {
    await db.prepare(sql).bind(...values).run();
  }
  async function all<T = Record<string, any>>(sql: string, ...values: unknown[]): Promise<T[]> {
    const result = await db.prepare(sql).bind(...values).all<T>();
    return result.results;
  }

  const integrations = {
    async saveState(rec: Record<string, any>) {
      await run(
        `INSERT INTO integration_state (integration_id, provider, category, lifecycle_state, connection_state, credential_refs_json, supported_actions_json, last_health_check, last_health_result_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(integration_id) DO UPDATE SET
           lifecycle_state = excluded.lifecycle_state,
           connection_state = excluded.connection_state,
           credential_refs_json = excluded.credential_refs_json,
           supported_actions_json = excluded.supported_actions_json,
           last_health_check = excluded.last_health_check,
           last_health_result_json = excluded.last_health_result_json,
           updated_at = excluded.updated_at`,
        rec.id, rec.provider || null, rec.category || null, rec.lifecycleState, rec.connectionState || "UNKNOWN",
        JSON.stringify(rec.credentialRefs || []), JSON.stringify(rec.supportedActions || []),
        rec.lastHealthCheck || null, rec.lastHealthResult ? JSON.stringify(rec.lastHealthResult) : null,
        rec.updatedAt || now().toISOString(),
      );
    },
    async loadStates() {
      const rows = await all("SELECT * FROM integration_state");
      return rows.map((r) => ({
        id: r.integration_id,
        provider: r.provider,
        category: r.category,
        lifecycleState: r.lifecycle_state,
        connectionState: r.connection_state,
        credentialRefs: JSON.parse(r.credential_refs_json || "[]"),
        supportedActions: JSON.parse(r.supported_actions_json || "[]"),
        lastHealthCheck: r.last_health_check,
        lastHealthResult: r.last_health_result_json ? JSON.parse(r.last_health_result_json) : null,
        updatedAt: r.updated_at,
      }));
    },
    async saveAssignment(a: Record<string, any>) {
      await run(
        `INSERT INTO integration_assignments (integration_id, target_type, target_id, scopes_json, granted_by, granted_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(integration_id, target_type, target_id) DO UPDATE SET
           scopes_json = excluded.scopes_json, updated_at = excluded.updated_at`,
        a.integrationId, a.type, a.targetId, JSON.stringify(a.scopes || []), a.grantedBy || null,
        a.grantedAt || now().toISOString(), a.updatedAt || now().toISOString(),
      );
    },
    async deleteAssignment(integrationId: string, type: string, targetId: string) {
      await run("DELETE FROM integration_assignments WHERE integration_id = ? AND target_type = ? AND target_id = ?", integrationId, type, targetId);
    },
    async deleteAssignmentsFor(integrationId: string) {
      await run("DELETE FROM integration_assignments WHERE integration_id = ?", integrationId);
    },
    async loadAssignments() {
      const rows = await all("SELECT * FROM integration_assignments");
      return rows.map((r) => ({
        integrationId: r.integration_id,
        type: r.target_type,
        targetId: r.target_id,
        scopes: JSON.parse(r.scopes_json || "[]"),
        grantedBy: r.granted_by,
        grantedAt: r.granted_at,
        updatedAt: r.updated_at,
      }));
    },
    async appendAudit(entry: Record<string, any>) {
      await run(
        "INSERT INTO integration_audit (audit_id, integration_id, event, actor, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        `iaudit_${crypto.randomUUID()}`, entry.integrationId || null, entry.event, entry.actor || null,
        JSON.stringify(entry.details || {}), entry.at || now().toISOString(),
      );
    },
    async listAudit(integrationId: string | null = null) {
      const rows = integrationId
        ? await all("SELECT * FROM integration_audit WHERE integration_id = ? ORDER BY created_at", integrationId)
        : await all("SELECT * FROM integration_audit ORDER BY created_at");
      return rows.map((r) => ({ auditId: r.audit_id, integrationId: r.integration_id, event: r.event, actor: r.actor, details: JSON.parse(r.details_json || "{}"), at: r.created_at }));
    },
  };

  const projects = {
    async saveProject(p: Record<string, any>) {
      await run(
        `INSERT INTO project_bindings (project_id, name, domain, status, record_json, validation_report_json, capability_profile_json, approval_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           name = excluded.name, domain = excluded.domain, status = excluded.status,
           record_json = excluded.record_json, validation_report_json = excluded.validation_report_json,
           capability_profile_json = excluded.capability_profile_json, approval_json = excluded.approval_json,
           updated_at = excluded.updated_at`,
        p.id, p.name, p.domain || null, p.status, JSON.stringify(p),
        p.validationReport ? JSON.stringify(p.validationReport) : null,
        p.capabilityProfile ? JSON.stringify(p.capabilityProfile) : null,
        p.approval ? JSON.stringify(p.approval) : null,
        p.createdAt || now().toISOString(), p.updatedAt || now().toISOString(),
      );
    },
    async loadProjects() {
      const rows = await all("SELECT record_json FROM project_bindings");
      return rows.map((r) => JSON.parse(r.record_json));
    },
    async appendAudit(entry: Record<string, any>) {
      await run(
        "INSERT INTO project_audit (audit_id, project_id, event, actor, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        `paudit_${crypto.randomUUID()}`, entry.projectId || null, entry.event, entry.actor || null,
        JSON.stringify(entry.details || {}), entry.at || now().toISOString(),
      );
    },
    async listAudit(projectId: string | null = null) {
      const rows = projectId
        ? await all("SELECT * FROM project_audit WHERE project_id = ? ORDER BY created_at", projectId)
        : await all("SELECT * FROM project_audit ORDER BY created_at");
      return rows.map((r) => ({ auditId: r.audit_id, projectId: r.project_id, event: r.event, actor: r.actor, details: JSON.parse(r.details_json || "{}"), at: r.created_at }));
    },
  };

  return { integrations, projects };
}
