import { commitInWeek } from "@/shared/thread-archive";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import type { AppSnapshot } from "@/shared/domain";
import { comparisonKey, type RepositoryCommits } from "@/shared/workspace-changes";
import { CommitList } from "./WorkspaceChangeDetails";

export function useBranchChanges(snapshot: AppSnapshot, threadId: string, visible: boolean, week?: string, endWeek?: string) {
  const client = useQueryClient();
  const workspaces = snapshot.workspaces.filter((workspace) => workspace.workThreadId === threadId && workspace.kind === "worktree");
  const queries = useQueries({ queries: workspaces.map((workspace) => {
    const base = snapshot.projects.find(project => project.id === workspace.projectId)?.baseBranch || workspace.baseBranch;
    const queryKey = ["branch-commits", workspace.id, workspace.status, base, workspace.path, workspace.gitBaseline?.commit, workspace.gitBaseline?.unborn];
    return {
      queryKey, enabled: visible, staleTime: 0, retry: false,
      refetchOnWindowFocus: false, refetchOnReconnect: false, networkMode: "always" as const,
      queryFn: async (): Promise<RepositoryCommits> => {
        const cached = client.getQueryData<RepositoryCommits>(queryKey);
        const result = await window.desktop.inspectBranchCommits(workspace.id, true, cached && comparisonKey(cached));
        const repository = result ?? cached;
        if (!repository) throw new Error("Branch comparison unavailable");
        return repository;
      }
    };
  }) });

  const forWeek = (repository: RepositoryCommits): RepositoryCommits => week && endWeek ? {
    ...repository, commits: repository.commits.filter(commit => commitInWeek(commit, week, endWeek))
  } : repository;
  const count = queries.length && queries.every((query) => query.data && !query.isError)
    ? queries.reduce((sum, query) => sum + forWeek(query.data!).commits.length, 0) : undefined;
  const panel = visible && workspaces.length > 0 && <>
    <strong>Active Workspaces</strong>
    {workspaces.map((workspace, index) => {
      const query = queries[index]!;
      const repository = query.data;
      const project = snapshot.projects.find((item) => item.id === workspace.projectId);
      const device = snapshot.devices.find((item) => item.id === workspace.deviceId);
      return <section className="creation-workspace workspace-changes live-comparison" key={workspace.id}>
        <div className="creation-workspace-heading"><strong>{workspace.name}</strong>
          <span>{project?.name} · {device?.name}</span>
        </div>
        {query.isFetching && <p role="status">Checking workspace history…</p>}
        {query.error && !query.isFetching && <>
          <p role="alert" className="workspace-change-warning">{repository && "Showing previous results. "}{query.error.message}</p>
          <button className="button" type="button" onClick={() => void query.refetch()}>Retry</button>
        </>}
        {repository && <CommitList repository={forWeek(repository)} inline />}
      </section>;
    })}
  </>;
  return { count, panel };
}
