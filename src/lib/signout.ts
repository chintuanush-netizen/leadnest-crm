import { supabase } from "./supabase";
import { pushToken } from "./native";

/** Sign out, and stop new-lead alerts going to this phone. */
export async function signOut() {
  const t = pushToken();
  if (t) await supabase.rpc("unregister_push_token", { p_token: t }).then(() => {}, () => {});
  await supabase.auth.signOut();
}
