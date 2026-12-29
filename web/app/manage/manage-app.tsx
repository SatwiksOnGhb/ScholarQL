"use client";

import { Menu } from "@base-ui/react/menu";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  FilePlus,
  FileText,
  History,
  KeyRound,
  LogOut,
  Users,
  UserCog,
} from "lucide-react";
import { useId, useState } from "react";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, unwrap } from "@/lib/api";
import { authHeader, type Session, setSession, useSession, useSessionEnded } from "@/lib/use-admin";
import { cn } from "@/lib/utils";

import { Accounts } from "./accounts";
import { ActivityLog } from "./activity-log";
import { AddPaper } from "./add-paper";
import { DuplicateAuthors } from "./duplicate-authors";
import { MyAccount } from "./my-account";
import { PaperEditor } from "./paper-editor";

const SECTIONS = {
  add: { label: "Add a paper", icon: FilePlus, component: AddPaper, adminOnly: false },
  papers: { label: "Edit papers", icon: FileText, component: PaperEditor, adminOnly: false },
  authors: { label: "Duplicate authors", icon: Users, component: DuplicateAuthors, adminOnly: true },
  activity: { label: "Activity log", icon: History, component: ActivityLog, adminOnly: false },
  accounts: { label: "Accounts", icon: UserCog, component: Accounts, adminOnly: true },
  me: { label: "My password", icon: KeyRound, component: MyAccount, adminOnly: false },
};
type SectionKey = keyof typeof SECTIONS;

export function ManageApp() {
  const session = useSession();
  // A new person starts afresh: nothing the last one opened or loaded may show
  return session ? <Workspace key={session.token} session={session} /> : <SignIn />;
}

function Workspace({ session }: { session: Session }) {
  const queryClient = useQueryClient();
  const [section, setSection] = useState<SectionKey>("add");
  const signOut = useMutation({
    mutationFn: () => unwrap(api.POST("/manage/logout", { headers: authHeader() })),
    onSettled: () => {
      setSession(null);
      queryClient.removeQueries({ queryKey: ["manage"] });
    },
  });
  const admin = session.role === "admin";
  const Section = SECTIONS[section].component;

  return (
    <div className="grid items-start gap-8 lg:grid-cols-[13rem_minmax(0,1fr)]">
      <div className="min-w-0 lg:sticky lg:top-6">
        <h1 className="mb-4 text-xl font-semibold">Manage</h1>
        <nav aria-label="Manage">
          <ul className="flex flex-wrap gap-1 lg:flex-col">
            {(Object.keys(SECTIONS) as SectionKey[])
              .filter((key) => admin || !SECTIONS[key].adminOnly)
              .map((key) => {
                const { icon: Icon, label } = SECTIONS[key];
                return (
                  <li key={key}>
                    <button
                      type="button"
                      aria-current={section === key ? "page" : undefined}
                      onClick={() => setSection(key)}
                      className={cn(
                        "flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left whitespace-nowrap text-muted-foreground hover:bg-muted hover:text-foreground",
                        section === key && "bg-secondary font-medium text-foreground",
                      )}
                    >
                      <Icon className="size-4 shrink-0" aria-hidden="true" />
                      {label}
                    </button>
                  </li>
                );
              })}
          </ul>
        </nav>
      </div>
      <div className="min-w-0">
        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <h2 className="text-3xl font-semibold tracking-tight">{SECTIONS[section].label}</h2>
          <AccountMenu
            session={session}
            busy={signOut.isPending}
            onPassword={() => setSection("me")}
            onSignOut={() => signOut.mutate()}
          />
        </div>
        <Section />
      </div>
    </div>
  );
}

function AccountMenu({
  session,
  busy,
  onPassword,
  onSignOut,
}: {
  session: Session;
  busy: boolean;
  onPassword: () => void;
  onSignOut: () => void;
}) {
  const role = session.role === "admin" ? "Admin" : "Editor";
  const item =
    "flex cursor-default items-center gap-2.5 rounded-md px-3 py-2 outline-none data-highlighted:bg-muted";
  return (
    <Menu.Root>
      <Menu.Trigger
        render={
          <Button
            variant="outline"
            disabled={busy}
            aria-label={`Account: ${session.display_name}, ${role}`}
          />
        }
      >
        <span className="max-w-40 truncate">{session.display_name}</span>
        <span className="font-normal text-muted-foreground">{role}</span>
        <ChevronDown data-icon="inline-end" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={6} className="z-40">
          <Menu.Popup className="min-w-56 rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg outline-none">
            <div className="mb-1 border-b px-3 pt-1.5 pb-2.5">
              <p className="font-medium">{session.display_name}</p>
              <p className="text-sm text-muted-foreground">
                {session.username} · {role}
              </p>
            </div>
            <Menu.Item className={item} onClick={onPassword}>
              <KeyRound className="size-4" aria-hidden="true" />
              My password
            </Menu.Item>
            <Menu.Item className={item} onClick={onSignOut}>
              <LogOut className="size-4" aria-hidden="true" />
              Sign out
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function SignIn() {
  const nameId = useId();
  const passwordId = useId();
  const ended = useSessionEnded();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const queryClient = useQueryClient();
  const signIn = useMutation({
    mutationFn: () => unwrap(api.POST("/manage/login", { body: { username, password } })),
    onSuccess: ({ token, username, display_name, role }) => {
      queryClient.removeQueries({ queryKey: ["manage"] });
      setSession({ token, username, display_name, role });
    },
  });

  return (
    <div className="mx-auto max-w-md pt-4 sm:pt-12">
      <PageHeader
        title="Manage"
        description="For the project team. You don't need an account to ask, search or browse."
      />
      {ended && (
        <div role="status" className="mb-6 rounded-xl border border-warning-border bg-warning-soft p-4">
          <p className="font-semibold">Your session has ended</p>
          <p>
            Sessions last 2 hours, and also end when an admin changes your account. Sign in to carry
            on.
          </p>
        </div>
      )}
      <form
        className="panel space-y-5 p-6"
        onSubmit={(e) => {
          e.preventDefault();
          signIn.mutate();
        }}
      >
        <div className="space-y-2">
          <label htmlFor={nameId} className="font-medium">
            Username
          </label>
          <Input
            id={nameId}
            autoComplete="username"
            autoCapitalize="none"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <label htmlFor={passwordId} className="font-medium">
            Password
          </label>
          <Input
            id={passwordId}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={signIn.isError || undefined}
          />
        </div>
        {signIn.isError && (
          <p role="alert" className="text-destructive">
            {signIn.error.message}
          </p>
        )}
        <Button
          type="submit"
          size="lg"
          className="w-full"
          disabled={!username.trim() || !password || signIn.isPending}
        >
          {signIn.isPending ? "Signing in…" : "Sign in"}
        </Button>
        <p className="text-sm text-muted-foreground">
          Forgotten your password? Ask an admin to set a new one.
        </p>
      </form>
    </div>
  );
}
