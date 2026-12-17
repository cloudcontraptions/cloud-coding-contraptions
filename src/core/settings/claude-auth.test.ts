import { describe, expect, it } from "vitest";
import {
  BILLING_VARIABLES,
  billingVariableMessage,
  isClaudeAuth,
  OAUTH_TOKEN_MESSAGE,
  OAUTH_TOKEN_VARIABLE,
  refusedVariables,
  removeSavedOauthToken,
  resolveClaudeAuth,
  sessionEnvProblem,
} from "./claude-auth";

describe("how Claude Code signs in", () => {
  // Spec 0002 AC-1: a new installation starts on the subscription; a profile with a key saved
  // starts on the key; a saved choice wins
  it("defaults to the key when one is saved, else to the subscription", () => {
    expect(resolveClaudeAuth({}, false)).toBe("subscription");
    expect(resolveClaudeAuth({}, true)).toBe("api-key");
    expect(resolveClaudeAuth({ claudeAuth: "subscription" }, true)).toBe("subscription");
    expect(resolveClaudeAuth({ claudeAuth: "api-key" }, false)).toBe("api-key");
  });

  it("knows the two modes and nothing else", () => {
    expect(isClaudeAuth("subscription")).toBe(true);
    expect(isClaudeAuth("api-key")).toBe(true);
    for (const value of ["oauth", "", undefined, null, 1]) expect(isClaudeAuth(value)).toBe(false);
  });

  // Spec 0002 AC-7: a subscription token is refused as a session variable, whichever the choice
  it("refuses CLAUDE_CODE_OAUTH_TOKEN in either mode, with the AC-7 message", () => {
    expect(OAUTH_TOKEN_MESSAGE).toBe(
      "The app can't store a Claude subscription token. Choose \"My Claude subscription\" and sign in with /login in the session's tab instead.",
    );
    for (const mode of ["subscription", "api-key"] as const) {
      expect(sessionEnvProblem({ CLAUDE_CODE_OAUTH_TOKEN: "x" }, mode)).toBe(OAUTH_TOKEN_MESSAGE);
      // It's named first, whatever else is wrong.
      expect(
        sessionEnvProblem({ ANTHROPIC_API_KEY: "k", CLAUDE_CODE_OAUTH_TOKEN: "x" }, mode),
      ).toBe(OAUTH_TOKEN_MESSAGE);
    }
  });

  // Spec 0002 AC-8: in subscription mode, a variable that would bill something else is refused,
  // naming it; with the key, it's allowed
  it("refuses the variables that bill around the subscription, naming each, only in subscription mode", () => {
    expect([...BILLING_VARIABLES]).toEqual([
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "CLAUDE_CODE_USE_BEDROCK",
      "CLAUDE_CODE_USE_VERTEX",
      "CLAUDE_CODE_USE_FOUNDRY",
    ]);
    expect(billingVariableMessage("ANTHROPIC_API_KEY")).toBe(
      'Your session variables include ANTHROPIC_API_KEY, which would make Claude Code bill something other than your Claude subscription. Remove or clear it, or choose "An Anthropic API key".',
    );
    for (const name of BILLING_VARIABLES) {
      expect(sessionEnvProblem({ MY_TOOL: "1", [name]: "1" }, "subscription"), name).toBe(
        billingVariableMessage(name),
      );
      expect(sessionEnvProblem({ MY_TOOL: "1", [name]: "1" }, "api-key"), name).toBeUndefined();
    }
  });

  it("passes any other variable, and names are exact", () => {
    const env = { MY_TOOL: "1", anthropic_api_key: "k", ANTHROPIC_BASE_URL_X: "y" };
    expect(sessionEnvProblem(env, "subscription")).toBeUndefined();
    expect(sessionEnvProblem({}, "subscription")).toBeUndefined();
  });

  // Spec 0002 AC-7, AC-8: what Claude Code is never given, in each mode
  it("lists the variables Claude Code never gets in each mode", () => {
    expect(refusedVariables("api-key")).toEqual([OAUTH_TOKEN_VARIABLE]);
    expect(refusedVariables("subscription")).toEqual([OAUTH_TOKEN_VARIABLE, ...BILLING_VARIABLES]);
  });
});

describe("the startup clean-up", () => {
  function store(initial?: Record<string, string>) {
    const values = new Map<string, string>();
    if (initial) values.set("session-env", JSON.stringify(initial));
    return {
      values,
      getJson: <T>(name: string) => {
        const raw = values.get(name);
        return raw === undefined ? undefined : (JSON.parse(raw) as T);
      },
      setJson: (name: string, value: unknown) => void values.set(name, JSON.stringify(value)),
      delete: (name: string) => void values.delete(name),
    };
  }
  const TOKEN = "sk-ant-oat01-EXAMPLEexampleEXAMPLEexample";

  // Spec 0002 AC-7: a subscription token saved by an earlier version is deleted at startup, and
  // only its name is logged
  it("deletes a saved CLAUDE_CODE_OAUTH_TOKEN, keeps the other variables, and logs only the name", () => {
    const saved = store({ NPM_TOKEN: "npm_1", CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
    const logged: string[] = [];
    expect(removeSavedOauthToken(saved, "session-env", (m) => logged.push(m))).toBe(true);
    expect(saved.getJson("session-env")).toEqual({ NPM_TOKEN: "npm_1" });
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("CLAUDE_CODE_OAUTH_TOKEN");
    expect(logged[0]).not.toContain(TOKEN);
  });

  it("deletes the variables when the token was the only one", () => {
    const saved = store({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
    expect(removeSavedOauthToken(saved, "session-env", () => undefined)).toBe(true);
    expect(saved.values.has("session-env")).toBe(false);
  });

  it("changes nothing without one", () => {
    const logged: string[] = [];
    const saved = store({ NPM_TOKEN: "npm_1" });
    expect(removeSavedOauthToken(saved, "session-env", (m) => logged.push(m))).toBe(false);
    expect(removeSavedOauthToken(store(), "session-env", (m) => logged.push(m))).toBe(false);
    expect(saved.getJson("session-env")).toEqual({ NPM_TOKEN: "npm_1" });
    expect(logged).toEqual([]);
  });
});
