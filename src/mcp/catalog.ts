// Catálogo das ferramentas MCP por escopo (leve: usado no servidor, na tela e nos testes).
import type { McpScope } from "./keys";

/** Ferramentas por escopo (também usado na tela e na documentação). */
export const TOOL_SCOPES: Record<string, McpScope> = {
  agenthub_system_status: "agenthub:read",
  agenthub_list_missions: "agenthub:read",
  agenthub_get_mission: "agenthub:read",
  agenthub_list_tasks: "agenthub:read",
  agenthub_list_deliveries: "agenthub:read",
  agenthub_get_delivery: "agenthub:read",
  agenthub_list_security_targets: "agenthub:read",
  agenthub_list_security_runs: "agenthub:read",
  agenthub_get_security_run: "agenthub:read",
  agenthub_list_security_findings: "agenthub:read",
  agenthub_provider_status: "agenthub:read",
  agenthub_performance_summary: "agenthub:read",
  agenthub_recent_activity: "agenthub:read",
  agenthub_create_mission: "agenthub:write",
  agenthub_pause_mission: "agenthub:write",
  agenthub_resume_mission: "agenthub:write",
  agenthub_cancel_mission: "agenthub:write",
  agenthub_run_security_check: "agenthub:write",
  agenthub_retry_ai_analysis: "agenthub:write",
  agenthub_request_approval: "agenthub:write",
};
