import { mutationOptions, useMutationState, type Mutation, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { desktopError } from "./desktop-error";
import type { Todo, TodoTarget } from "@/shared/domain";

type Completion = TodoTarget & { completed: boolean };
const mutationKey = ["todo-completion"];

export function todoCompletionOptions(client: QueryClient, save: (input: Completion) => Promise<void>) {
  return mutationOptions({
    mutationKey,
    networkMode: "always",
    mutationFn: save,
    // Keep the pending change visible until the committed snapshot arrives.
    onSuccess: () => client.invalidateQueries({ queryKey: ["snapshot"] }),
    onError: error => {
      toast.error(desktopError(error));
      void client.invalidateQueries({ queryKey: ["snapshot"] });
    }
  });
}

export const pendingTodoOptions = {
  filters: { mutationKey, status: "pending" as const },
  select: ({ state }: Mutation) => ({ ...state.variables as Completion, submittedAt: state.submittedAt })
};

function matches(change: TodoTarget, id: string, workThreadId?: string) {
  return change.id === id && change.workThreadId === workThreadId;
}

// A second click can arrive before React renders the disabled control.
export function isTodoSaving(client: QueryClient, target: TodoTarget) {
  return client.isMutating({
    mutationKey,
    predicate: mutation => matches(pendingTodoOptions.select(mutation), target.id, target.workThreadId)
  }) > 0;
}

export function todoCompletionView(pending: (Completion & { submittedAt: number })[]) {
  const find = (todo: Todo, workThreadId?: string) =>
    pending.find(change => matches(change, todo.id, workThreadId));
  return {
    isPending: (todo: Todo, workThreadId?: string) => Boolean(find(todo, workThreadId)),
    display(todo: Todo, workThreadId?: string): Todo {
      const change = find(todo, workThreadId);
      if (!change || change.completed === Boolean(todo.completedAt)) return todo;
      return { ...todo, completedAt: change.completed ? new Date(change.submittedAt).toISOString() : undefined };
    },
    countOpen(todos: Todo[] = [], workThreadId?: string) {
      return todos.filter(todo => !(find(todo, workThreadId)?.completed ?? Boolean(todo.completedAt))).length;
    }
  };
}

export function useTodoCompletionView() {
  return todoCompletionView(useMutationState(pendingTodoOptions));
}
