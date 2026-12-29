"use client";

import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { authHeader, unwrapAdmin, useSession } from "@/lib/use-admin";
import { checkPassword, MIN_PASSWORD } from "@/lib/validate";

import { CheckedInput, Field } from "./shared";

export function MyAccount() {
  const session = useSession();
  const [oldPassword, setOld] = useState("");
  const [newPassword, setNew] = useState("");
  const [again, setAgain] = useState("");
  const change = useMutation({
    mutationFn: () =>
      unwrapAdmin(
        api.POST("/manage/me/password", {
          headers: authHeader(),
          body: { old_password: oldPassword, new_password: newPassword },
        }),
      ),
    onSuccess: () => {
      setOld("");
      setNew("");
      setAgain("");
    },
  });
  const differ = again !== "" && again !== newPassword;

  return (
    <form
      className="panel max-w-md space-y-5 p-6"
      onSubmit={(e) => {
        e.preventDefault();
        change.mutate();
      }}
    >
      <input type="hidden" autoComplete="username" value={session?.username ?? ""} readOnly />
      <Field label="Current password">
        {(id) => (
          <Input
            id={id}
            type="password"
            autoComplete="current-password"
            value={oldPassword}
            onChange={(e) => setOld(e.target.value)}
          />
        )}
      </Field>
      <CheckedInput
        label="New password"
        hint={`(at least ${MIN_PASSWORD} characters)`}
        check={checkPassword}
        type="password"
        autoComplete="new-password"
        maxLength={72}
        value={newPassword}
        onChange={setNew}
      />
      <Field label="New password again">
        {(id) => (
          <Input
            id={id}
            type="password"
            autoComplete="new-password"
            maxLength={72}
            value={again}
            onChange={(e) => setAgain(e.target.value)}
            aria-invalid={differ || undefined}
          />
        )}
      </Field>
      {differ && <p className="text-destructive">The two new passwords are different.</p>}
      {change.isError && (
        <p role="alert" className="text-destructive">
          {change.error.message}
        </p>
      )}
      {change.isSuccess && (
        <p role="status">
          Password changed. Your other sessions have been signed out.
        </p>
      )}
      <Button
        type="submit"
        disabled={
          !oldPassword ||
          newPassword.length < MIN_PASSWORD ||
          again !== newPassword ||
          change.isPending
        }
      >
        {change.isPending ? "Changing…" : "Change password"}
      </Button>
    </form>
  );
}
