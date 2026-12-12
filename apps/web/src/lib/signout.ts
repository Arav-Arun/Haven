"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";
import { forgetAccountCache, useDrive } from "./drive";

/** Signs this device out: forgets its keys, drops this tab's quick-start lists (they belong to the account that's
 * leaving) and goes back to the front page. Settings and the menu both use it. */
export function useSignOut() {
  const router = useRouter();
  const { client, setIdentity } = useDrive();
  return useCallback(async () => {
    if (!client) return;
    await client.signOut();
    forgetAccountCache();
    setIdentity(null);
    router.push("/");
  }, [client, setIdentity, router]);
}
