// No dependencies: the VM agent, the main process and the renderer all use these rules.

/**
 * How Claude Code in a session signs in (spec 0002). "subscription": the Developer signs in with
 * /login in each tab, through Anthropic's own flow, and the app never handles that sign-in.
 * "api-key": the Anthropic API key saved in Settings.
 */
export const CLAUDE_AUTHS = ["subscription", "api-key"] as const;
export type ClaudeAuth = (typeof CLAUDE_AUTHS)[number];

export function isClaudeAuth(value: unknown): value is ClaudeAuth {
  return (CLAUDE_AUTHS as readonly unknown[]).includes(value);
}

/**
 * The choice, or for a profile that hasn't made one: the key when one is saved (it opened every
 * session with it so far), else the subscription (AC-1).
 */
export function resolveClaudeAuth(
  settings: { claudeAuth?: ClaudeAuth | undefined },
  hasApiKey: boolean,
): ClaudeAuth {
  return settings.claudeAuth ?? (hasApiKey ? "api-key" : "subscription");
}

/**
 * A `claude setup-token` token. Anthropic's terms don't let the app store or pass on a Claude
 * sign-in, so it's refused in either mode (AC-7).
 */
export const OAUTH_TOKEN_VARIABLE = "CLAUDE_CODE_OAUTH_TOKEN";

/** Variables that make Claude Code bill an API key or a cloud instead of the subscription (AC-8). */
export const BILLING_VARIABLES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
] as const;

export const OAUTH_TOKEN_MESSAGE =
  "The app can't store a Claude subscription token. Choose \"My Claude subscription\" and sign in with /login in the session's tab instead.";

export function billingVariableMessage(name: string): string {
  return `Your session variables include ${name}, which would make Claude Code bill something other than your Claude subscription. Remove or clear it, or choose "An Anthropic API key".`;
}

/** The variables Claude Code is never given in this mode, whatever the Developer saved. */
export function refusedVariables(mode: ClaudeAuth): string[] {
  return mode === "subscription"
    ? [OAUTH_TOKEN_VARIABLE, ...BILLING_VARIABLES]
    : [OAUTH_TOKEN_VARIABLE];
}

/** Why these session variables can't be used in this mode, or undefined when they can. */
export function sessionEnvProblem(
  env: Record<string, string>,
  mode: ClaudeAuth,
): string | undefined {
  const names = Object.keys(env);
  if (names.includes(OAUTH_TOKEN_VARIABLE)) return OAUTH_TOKEN_MESSAGE;
  if (mode !== "subscription") return undefined;
  const billing: readonly string[] = BILLING_VARIABLES;
  const found = names.find((name) => billing.includes(name));
  return found ? billingVariableMessage(found) : undefined;
}

/** Where the Developer's session variables are kept: the secret store's JSON methods. */
export interface SessionEnvStore {
  getJson<T>(name: string): T | undefined;
  setJson(name: string, value: unknown): void;
  delete(name: string): void;
}

/**
 * Deletes a CLAUDE_CODE_OAUTH_TOKEN variable an earlier version of the app saved, keeping the
 * others, and logs only its name (AC-7). Run at startup. Returns whether there was one.
 */
export function removeSavedOauthToken(
  store: SessionEnvStore,
  secretName: string,
  log: (message: string) => void,
): boolean {
  const env = store.getJson<Record<string, string>>(secretName);
  if (!env || typeof env !== "object" || !Object.hasOwn(env, OAUTH_TOKEN_VARIABLE)) return false;
  const others = Object.fromEntries(
    Object.entries(env).filter(([name]) => name !== OAUTH_TOKEN_VARIABLE),
  );
  if (Object.keys(others).length === 0) store.delete(secretName);
  else store.setJson(secretName, others);
  log(
    `Deleted the saved session variable ${OAUTH_TOKEN_VARIABLE}: the app can't store a Claude subscription token`,
  );
  return true;
}
