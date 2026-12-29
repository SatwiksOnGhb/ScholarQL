"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import { useState } from "react";

import { NativeSelect } from "@/components/native-select";
import { QueryResult } from "@/components/query-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api, type Schemas } from "@/lib/api";
import { authHeader, unwrapAdmin, useSession } from "@/lib/use-admin";
import { cn } from "@/lib/utils";
import { checkFilled, checkPassword, checkUsername, MIN_PASSWORD } from "@/lib/validate";

import { CheckedInput, Field, when } from "./shared";

type Row = Schemas["AccountRow"];
type Role = Row["role"];

const ROLES: Record<Role, { label: string; can: string }> = {
  editor: { label: "Editor", can: "Adds and edits papers, and undoes their own edits." },
  admin: {
    label: "Admin",
    can: "Also removes, hides and merges, undoes anyone's edits and manages accounts.",
  },
};

/** Admins only: who can use the Manage page, and as what. */
export function Accounts() {
  const [adding, setAdding] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const accounts = useQuery({
    queryKey: ["manage", "accounts"],
    queryFn: () => unwrapAdmin(api.GET("/manage/accounts", { headers: authHeader() })),
  });
  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <dl className="max-w-2xl space-y-1">
          {Object.values(ROLES).map((r) => (
            <div key={r.label} className="flex gap-2">
              <dt className="w-16 shrink-0 font-medium">{r.label}</dt>
              <dd className="text-muted-foreground">{r.can}</dd>
            </div>
          ))}
        </dl>
        <Button
          onClick={() => {
            setCreated(null);
            setAdding(true);
          }}
        >
          <UserPlus data-icon="inline-start" />
          New account
        </Button>
      </div>
      {created && (
        <p role="status" className="panel p-4">
          Account created for {created}. Tell them the first password in person.
        </p>
      )}
      <QueryResult query={accounts}>
        {(data) => (
          <ul className="panel divide-y" aria-label="Accounts">
            {data.accounts.map((a) => (
              <AccountItem key={a.account_id} account={a} />
            ))}
          </ul>
        )}
      </QueryResult>
      <p className="text-sm text-muted-foreground">
        Accounts can&apos;t be deleted, only switched off, so the history always says who did what.
      </p>
      {adding && (
        <NewAccount
          onClose={() => setAdding(false)}
          onCreated={(name) => {
            setAdding(false);
            setCreated(name);
          }}
        />
      )}
    </section>
  );
}

function AccountItem({ account }: { account: Row }) {
  const me = useSession();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<"password" | "switch-off" | null>(null);
  const [password, setPassword] = useState("");
  const update = useMutation({
    mutationFn: (body: Schemas["AccountUpdate"]) =>
      unwrapAdmin(
        api.PATCH("/manage/accounts/{account_id}", {
          params: { path: { account_id: account.account_id } },
          headers: authHeader(),
          body,
        }),
      ),
    onSuccess: (data) => {
      setOpen(null);
      setPassword("");
      queryClient.setQueryData(["manage", "accounts"], data);
      return queryClient.invalidateQueries({ queryKey: ["manage", "activity"] });
    },
  });
  const isMe = me?.username === account.username;
  const close = () => {
    setOpen(null);
    setPassword("");
    update.reset();
  };

  return (
    <li className={cn("space-y-3 px-5 py-4", !account.is_active && "bg-muted")}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1 basis-56">
          <p className="flex flex-wrap items-center gap-2 font-medium">
            {account.display_name}
            {isMe && <span className="font-normal text-muted-foreground">(you)</span>}
            {!account.is_active && <Badge variant="destructive">Switched off</Badge>}
          </p>
          <p className="text-sm text-muted-foreground">
            {account.username} ·{" "}
            {account.last_sign_in ? `last signed in ${when(account.last_sign_in)}` : "never signed in"}
          </p>
        </div>
        {isMe ? (
          <Badge variant="outline">Admin</Badge>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              aria-label={`Role of ${account.display_name}`}
              title={ROLES[account.role].can}
              value={account.role}
              disabled={update.isPending}
              onChange={(e) => update.mutate({ role: e.target.value as Role })}
            >
              <option value="editor">Editor</option>
              <option value="admin">Admin</option>
            </NativeSelect>
            <Button variant="outline" onClick={() => setOpen("password")}>
              Set password
            </Button>
            {account.is_active ? (
              <Button variant="destructive" onClick={() => setOpen("switch-off")}>
                Switch off
              </Button>
            ) : (
              <Button
                variant="outline"
                disabled={update.isPending}
                onClick={() => update.mutate({ is_active: true })}
              >
                Switch on
              </Button>
            )}
          </div>
        )}
      </div>
      {update.isError && !open && (
        <p role="alert" className="text-destructive">
          {update.error.message}
        </p>
      )}

      {open === "password" && (
        <Dialog title={`New password for ${account.display_name}`} onClose={close}>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              update.mutate({ password });
            }}
          >
            <Field label="New password" hint={`(at least ${MIN_PASSWORD} characters)`}>
              {(id) => (
                <Input
                  id={id}
                  type="password"
                  autoComplete="new-password"
                  maxLength={72}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              )}
            </Field>
            <p className="text-muted-foreground">
              They will be signed out everywhere. Tell them the new password in person.
            </p>
            {update.isError && (
              <p role="alert" className="text-destructive">
                {update.error.message}
              </p>
            )}
            <Button type="submit" disabled={password.length < MIN_PASSWORD || update.isPending}>
              {update.isPending ? "Saving…" : "Set password"}
            </Button>
          </form>
        </Dialog>
      )}
      {open === "switch-off" && (
        <ConfirmDialog
          destructive
          title={`Switch off ${account.display_name}'s account?`}
          confirm="Yes, switch it off"
          pending={update.isPending}
          error={update.error}
          onConfirm={() => update.mutate({ is_active: false })}
          onClose={close}
        >
          <p>
            They are signed out at once and can&apos;t sign in again. Their past edits stay in the
            history. You can switch the account back on at any time.
          </p>
        </ConfirmDialog>
      )}
    </li>
  );
}

const EMPTY = { username: "", display_name: "", password: "", role: "editor" as Role };

function NewAccount({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (name: string) => void;
}) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(EMPTY);
  const create = useMutation({
    mutationFn: () =>
      unwrapAdmin(api.POST("/manage/accounts", { headers: authHeader(), body: form })),
    onSuccess: (data) => {
      onCreated(form.display_name.trim());
      queryClient.setQueryData(["manage", "accounts"], data);
      return queryClient.invalidateQueries({ queryKey: ["manage", "activity"] });
    },
  });
  const set = (change: Partial<typeof EMPTY>) => setForm((f) => ({ ...f, ...change }));

  return (
    <Dialog title="New account" onClose={onClose}>
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <CheckedInput
          label="Name"
          check={checkFilled}
          maxLength={60}
          autoComplete="off"
          value={form.display_name}
          onChange={(display_name) => set({ display_name })}
        />
        <CheckedInput
          label="Username"
          check={checkUsername}
          maxLength={30}
          autoComplete="off"
          autoCapitalize="none"
          value={form.username}
          onChange={(username) => set({ username })}
        />
        <CheckedInput
          label="First password"
          hint={`(at least ${MIN_PASSWORD} characters)`}
          check={checkPassword}
          type="password"
          maxLength={72}
          autoComplete="new-password"
          value={form.password}
          onChange={(password) => set({ password })}
        />
        <fieldset className="space-y-2">
          <legend className="mb-2 font-medium">Role</legend>
          {(Object.keys(ROLES) as Role[]).map((role) => (
            <label
              key={role}
              className="flex cursor-pointer gap-3 rounded-lg border border-input p-3 has-checked:border-foreground has-checked:bg-muted"
            >
              <input
                type="radio"
                name="role"
                className="mt-1 size-4 accent-foreground"
                checked={form.role === role}
                onChange={() => set({ role })}
              />
              <span>
                <span className="font-medium">{ROLES[role].label}</span>
                <span className="block text-sm text-muted-foreground">{ROLES[role].can}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {create.isError && (
          <p role="alert" className="text-destructive">
            {create.error.message}
          </p>
        )}
        <Button
          type="submit"
          disabled={
            Boolean(
              checkFilled(form.display_name) ??
                checkUsername(form.username) ??
                checkPassword(form.password),
            ) ||
            create.isPending
          }
        >
          {create.isPending ? "Creating…" : "Create account"}
        </Button>
      </form>
    </Dialog>
  );
}
