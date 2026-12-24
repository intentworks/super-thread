import { useQueries, useQuery } from "@tanstack/react-query";
import { pluginError } from "./use-plugins";

export function useAgents(deviceId: string | undefined, active = true, includeDisabled = false) {
  const list = useQuery({
    queryKey: ["agents", deviceId],
    enabled: !!deviceId && active,
    queryFn: () => window.desktop.plugins.listAgents(deviceId!),
    retry: false
  });
  const agents = list.data ?? [];
  const checks = useQueries({
    queries: agents.map(agent => ({
      queryKey: ["agent-verification", deviceId, agent.pluginId, agent.id, agent.pluginRevision, agent.check],
      enabled: !!deviceId && active && (agent.enabled || includeDisabled),
      queryFn: () => window.desktop.plugins.verifyAgent(deviceId!, agent.id),
      retry: false
    }))
  });
  const rows = agents.map((agent, i) => {
    const check = checks[i]!;
    const status = !agent.enabled && !includeDisabled ? "Disabled" : check.error ? "Check failed" :
      check.data?.status === "installed" ? (agent.enabled ? "Ready" : "Disabled") : check.data?.status === "missing" ? "Not installed" :
      check.data?.status === "error" ? "Check failed" : "Checking…";
    return { agent, status, message: check.error ? pluginError(check.error) : check.data?.message };
  });
  return { rows, error: list.error, loading: list.isLoading };
}
