"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { ConfirmDialog } from "@/components/ui/dialog";
import { api, type Schemas } from "@/lib/api";
import { authHeader, unwrapAdmin } from "@/lib/use-admin";

import { refreshAll } from "./shared";

type Props = {
  paper: Schemas["PaperListItem"];
  onDone: (change: Schemas["PaperChange"]) => void;
  onClose: () => void;
};

/** Hiding keeps everything; the paper just stops being public. */
export function HidePaper({ paper, onDone, onClose }: Props) {
  const queryClient = useQueryClient();
  const hide = useMutation({
    mutationFn: () =>
      unwrapAdmin(
        api.POST("/manage/papers/{paper_id}/hide", {
          params: { path: { paper_id: paper.paper_id } },
          headers: authHeader(),
        }),
      ),
    onSuccess: async (change) => {
      onDone(change);
      await refreshAll(queryClient);
    },
  });
  return (
    <ConfirmDialog
      title="Hide this paper?"
      confirm="Yes, hide it"
      pending={hide.isPending}
      error={hide.error}
      onConfirm={() => hide.mutate()}
      onClose={onClose}
    >
      <p className="paper-title">{paper.title}</p>
      <p>
        It leaves the public pages, search and Ask. Nothing is deleted: its authors and citations
        stay as they are, and admins still see it.
      </p>
      <p className="text-muted-foreground">To bring it back, use Show under History.</p>
    </ConfirmDialog>
  );
}

/** Removing takes the paper and everything that hangs on it out of the database. */
export function RemovePaper({ paper, onDone, onClose }: Props) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () =>
      unwrapAdmin(
        api.DELETE("/manage/papers/{paper_id}", {
          params: { path: { paper_id: paper.paper_id } },
          headers: authHeader(),
        }),
      ),
    onSuccess: async (change) => {
      onDone(change);
      await refreshAll(queryClient);
    },
  });
  const n = paper.citation_count;
  return (
    <ConfirmDialog
      destructive
      title="Remove this paper?"
      confirm="Yes, remove it"
      cancel="Keep it"
      pending={remove.isPending}
      error={remove.error}
      onConfirm={() => remove.mutate()}
      onClose={onClose}
    >
      <p className="paper-title">{paper.title}</p>
      <p>These leave the database with it:</p>
      <ul className="list-disc space-y-1 pl-5">
        <li>its links to topics and the papers it cites</li>
        {n > 0 && (
          <li>
            {n.toLocaleString("en-US")} {n === 1 ? "citation" : "citations"} from other papers
          </li>
        )}
        <li>any author who has no other paper here</li>
      </ul>
      <p className="text-muted-foreground">
        To bring it back, use Restore under History. To only take it off the public pages, hide it
        instead.
      </p>
    </ConfirmDialog>
  );
}
