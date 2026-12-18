import { useQuery } from "@tanstack/react-query";

export function usePlugins() {
  return useQuery({ queryKey: ["plugins"], queryFn: () => window.desktop.plugins.list(), retry: false });
}

export const pluginError = (cause: unknown) => cause instanceof Error
  ? cause.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(cause);
