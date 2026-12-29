import { useSyncExternalStore } from "react";

import { ApiError, type Schemas, unwrap } from "@/lib/api";

/**
 * The Manage page's sign-in: a token that expires after 2 hours, and whose it is. sessionStorage
 * keeps it for this browser tab only. The password itself is never stored. The role here only
 * decides which buttons to show: the API and the database check every change themselves.
 */
export type Session = Pick<
  Schemas["LoginResponse"],
  "token" | "username" | "display_name" | "role"
>;

const KEY = "scholarql-session";
// Set when the server ended the session, so the sign-in form can say why it is there
const ENDED = "scholarql-session-ended";
const listeners = new Set<() => void>();

function read(key = KEY): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null; // storage blocked by the browser
  }
}

function parse(stored: string | null): Session | null {
  try {
    return stored ? (JSON.parse(stored) as Session) : null;
  } catch {
    return null;
  }
}

export function setSession(session: Session | null, { ended = false } = {}) {
  try {
    if (ended) sessionStorage.setItem(ENDED, "yes");
    else sessionStorage.removeItem(ENDED);
    if (session) sessionStorage.setItem(KEY, JSON.stringify(session));
    else sessionStorage.removeItem(KEY);
  } catch {
    // nothing to do: the person stays signed out
  }
  listeners.forEach((notify) => notify());
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

/** Who is signed in, or null (always null while rendering on the server). */
export function useSession(): Session | null {
  return parse(useSyncExternalStore(subscribe, () => read(), () => null));
}

/** True when the last session ended by itself rather than by signing out. */
export function useSessionEnded(): boolean {
  return useSyncExternalStore(subscribe, () => read(ENDED) !== null, () => false);
}

export function authHeader() {
  return { Authorization: `Bearer ${parse(read())?.token ?? ""}` };
}

/** unwrap() for /manage calls: an expired session signs the person out. */
export async function unwrapAdmin<T>(request: Parameters<typeof unwrap<T>>[0]): Promise<T> {
  try {
    return await unwrap(request);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      // Several requests can fail at once; the first one has already signed the person out
      if (read()) setSession(null, { ended: true });
    }
    throw error;
  }
}
