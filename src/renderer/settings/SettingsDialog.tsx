import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { sessionEnvProblem, type ClaudeAuth } from "../../core/settings/claude-auth";
import {
  ENV_COUNT_MAX,
  ENV_NAME,
  ENV_VALUE_MAX,
  IDLE_MINUTES_DEFAULT,
  IDLE_MINUTES_MAX,
  IDLE_MINUTES_MIN,
} from "../../core/settings/settings";
import type { InvokeResponse } from "../../shared/ipc";
import { invoke, messageOf } from "../api";
import { Modal } from "../dialogs/Modal";
import { withCode } from "../format";

type Settings = InvokeResponse<"settings:get">;
type SecretsStatus = InvokeResponse<"secrets:status">;
type AzureStatus = InvokeResponse<"azure:status">;
type Setup = Extract<InvokeResponse<"settings:save">, { ok: true }>["setup"];
type Region = InvokeResponse<"azure:regions">[number];
type VmSize = InvokeResponse<"azure:sizes">[number];

interface EnvRow {
  id: number;
  name: string;
  value: string;
}

type Errors = Partial<Record<string, string>>;

/** A credential as typed: surrounding spaces dropped, then one line with no spaces. */
function credentialError(value: string, what: string): string | undefined {
  if (!value) return undefined;
  if ([...value].some((c) => c.charCodeAt(0) <= 32 || c.charCodeAt(0) === 127)) {
    return `The ${what} is one line, with no spaces.`;
  }
  if (value.length > 4096) return `That's too long for a ${what}.`;
  return undefined;
}

/** The choice's hint, word for word from spec 0002 AC-1. */
const SUBSCRIPTION_HINT =
  "Sign in with /login in each new session's tab. Your Claude sign-in stays between Claude Code and Anthropic: the app never asks for it or keeps it. Claude Code keeps it on the session's VM until the session ends.";

function envErrors(rows: EnvRow[], claudeAuth: ClaudeAuth): Errors {
  const errors: Errors = {};
  const used = rows.filter((r) => r.name || r.value);
  if (used.length > ENV_COUNT_MAX) errors.env = `At most ${ENV_COUNT_MAX} variables.`;
  const seen = new Set<string>();
  for (const row of used) {
    const key = `env-${row.id}`;
    if (!row.name) errors[key] = "Give the variable a name.";
    else if (!ENV_NAME.test(row.name)) {
      errors[key] = "Use letters, digits and underscores, not starting with a digit.";
    } else if (seen.has(row.name)) errors[key] = `${row.name} is used twice.`;
    else if (new Blob([row.value]).size > ENV_VALUE_MAX) errors[key] = "At most 32 KB.";
    else {
      // A subscription token, or on the subscription a variable that bills something else
      // (spec 0002 AC-7, AC-8). The main process checks again, with the saved ones too.
      const problem = sessionEnvProblem({ [row.name]: row.value }, claudeAuth);
      if (problem) errors[key] = problem;
    }
    seen.add(row.name);
  }
  return errors;
}

export function SettingsDialog({ onClose }: { onClose(): void }) {
  return (
    <Modal labelledBy="settings-title" className="settings" onClose={onClose}>
      {(close) => <SettingsForm close={close} />}
    </Modal>
  );
}

function SettingsForm({ close }: { close(): void }) {
  const ids = useId();
  const [stored, setStored] = useState<Settings | null>(null);
  const [secrets, setSecrets] = useState<SecretsStatus | null>(null);
  const [azure, setAzure] = useState<AzureStatus | "checking">("checking");
  const [regions, setRegions] = useState<Region[] | null>(null);
  const [sizes, setSizes] = useState<VmSize[] | null>(null);

  const [subscriptionId, setSubscriptionId] = useState("");
  const [region, setRegion] = useState("");
  const [vmSize, setVmSize] = useState("");
  const [idle, setIdle] = useState(String(IDLE_MINUTES_DEFAULT));
  const [githubAuth, setGithubAuth] = useState<Settings["githubAuth"]>("token");
  const [claudeAuth, setClaudeAuth] = useState<ClaudeAuth>("subscription");
  const [apiKey, setApiKey] = useState("");
  const [token, setToken] = useState("");
  const [rows, setRows] = useState<EnvRow[]>([]);
  const nextRow = useRef(1);

  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [checks, setChecks] = useState(0);

  // What's saved, and the keychain.
  useEffect(() => {
    let live = true;
    Promise.all([invoke("settings:get"), invoke("secrets:status")])
      .then(([settings, status]) => {
        if (!live) return;
        setStored(settings);
        setSecrets(status);
        setSubscriptionId(settings.subscriptionId ?? "");
        setRegion(settings.region ?? "");
        setVmSize(settings.vmSize ?? "");
        setIdle(String(settings.idleMinutes));
        setGithubAuth(settings.githubAuth);
        setClaudeAuth(settings.claudeAuth);
      })
      .catch((err: unknown) => live && setFailure(messageOf(err)));
    return () => {
      live = false;
    };
  }, []);

  // The Azure CLI sign-in, again on "Check again".
  useEffect(() => {
    let live = true;
    invoke("azure:status")
      .then((status) => live && setAzure(status))
      .catch((err: unknown) => {
        if (!live) return;
        setAzure({ signedIn: false, reason: "unavailable", help: messageOf(err) });
      });
    return () => {
      live = false;
    };
  }, [checks]);

  const signedIn = azure !== "checking" && azure.signedIn;

  // The regions of the chosen subscription.
  useEffect(() => {
    if (!signedIn || !subscriptionId) return;
    let live = true;
    invoke("azure:regions", { subscriptionId })
      .then((list) => {
        if (!live) return;
        setRegions(list);
        setRegion((current) => (list.some((r) => r.name === current) ? current : ""));
      })
      .catch((err: unknown) => live && setFailure(messageOf(err)));
    return () => {
      live = false;
    };
  }, [signedIn, subscriptionId]);

  // The sizes available there, with the suggested one chosen when none is.
  useEffect(() => {
    if (!signedIn || !subscriptionId || !region) return;
    let live = true;
    invoke("azure:sizes", { subscriptionId, region })
      .then((list) => {
        if (!live) return;
        setSizes(list);
        setVmSize((current) =>
          list.some((s) => s.name === current)
            ? current
            : (list.find((s) => s.suggested)?.name ?? ""),
        );
      })
      .catch((err: unknown) => live && setFailure(messageOf(err)));
    return () => {
      live = false;
    };
  }, [signedIn, subscriptionId, region]);

  const keyring = secrets?.available ?? true;
  const subscriptions = signedIn ? azure.subscriptions : [];
  const subscription = subscriptions.find((s) => s.id === subscriptionId);
  const regionList = subscriptionId && regions ? regions : [];
  const sizeList = subscriptionId && region && sizes ? sizes : [];

  function edited() {
    setSaved(false);
    setFailure(null);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !stored) return;
    // The key field shows only for the key, so a key typed before switching isn't saved.
    const key = claudeAuth === "api-key" ? apiKey.trim() : "";
    const pat = githubAuth === "token" ? token.trim() : "";
    const idleMinutes = Number(idle);
    const found: Errors = {
      ...envErrors(rows, claudeAuth),
      apiKey: credentialError(key, "API key"),
      token: credentialError(pat, "token"),
    };
    if (!Number.isInteger(idleMinutes) || idleMinutes < IDLE_MINUTES_MIN) {
      found.idleMinutes = `At least ${IDLE_MINUTES_MIN} minutes.`;
    } else if (idleMinutes > IDLE_MINUTES_MAX)
      found.idleMinutes = "At most 24 hours (1440 minutes).";
    for (const k of Object.keys(found)) if (!found[k]) delete found[k];
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    setSaving(true);
    setSaved(false);
    setFailure(null);
    setSetup(null);
    try {
      const env = rows.filter((r) => r.name || r.value);
      const anySecret = !!key || !!pat || env.length > 0;
      const choiceChanged = githubAuth !== stored.githubAuth || claudeAuth !== stored.claudeAuth;
      if (anySecret || (keyring && choiceChanged)) {
        const result = await invoke("secrets:save", {
          githubAuth,
          claudeAuth,
          ...(key && { anthropicApiKey: key }),
          ...(pat && { githubToken: pat }),
          ...(env.length > 0 && {
            sessionEnv: Object.fromEntries(env.map((r) => [r.name, r.value])),
          }),
        });
        if (!result.ok) {
          // A refused variable is shown with the variables (spec 0002 AC-7, AC-8).
          if (result.error === "variable") setErrors({ env: result.reason });
          else setFailure(result.reason);
          return;
        }
      }
      const settings: Settings = {
        idleMinutes,
        githubAuth,
        claudeAuth,
        ...(subscriptionId && { subscriptionId }),
        ...(region && { region }),
        ...(vmSize && { vmSize }),
      };
      const result = await invoke("settings:save", settings);
      if (!result.ok) {
        // A refused saved variable shows with the variables (spec 0002 AC-8).
        const { variables, ...fields } = result.errors;
        setErrors({ ...fields, ...(variables && { env: variables }) });
        return;
      }
      setStored(settings);
      setSecrets(await invoke("secrets:status"));
      setApiKey("");
      setToken("");
      setRows([]);
      setSetup(result.setup);
      setSaved(true);
    } catch (err) {
      setFailure(messageOf(err));
    } finally {
      setSaving(false);
    }
  }

  async function clearVariables() {
    if (!stored) return;
    setFailure(null);
    try {
      const result = await invoke("secrets:save", {
        githubAuth: stored.githubAuth,
        claudeAuth: stored.claudeAuth,
        sessionEnv: {},
      });
      if (!result.ok) setFailure(result.reason);
      setSecrets(await invoke("secrets:status"));
    } catch (err) {
      setFailure(messageOf(err));
    }
  }

  const field = (name: string) => `${ids}-${name}`;
  const errorOf = (name: string) =>
    errors[name] ? (
      <p className="field-error" id={field(`${name}-error`)}>
        {errors[name]}
      </p>
    ) : null;
  const describedBy = (name: string, hint = true) =>
    [hint && field(`${name}-hint`), errors[name] && field(`${name}-error`)]
      .filter(Boolean)
      .join(" ") || undefined;

  let connection: ReactNode = null;
  if (saving && subscriptionId && region) {
    connection = "Setting up the region. The first time takes a minute or two.";
  } else if (setup?.state === "needs-admin") {
    connection = (
      <>
        <p>
          Azure didn&apos;t let the app create the role that lets a session&apos;s VM stop itself.
          An admin of the subscription can create it once with this command. Then save again.
        </p>
        <pre className="command">{setup.adminCommand}</pre>
      </>
    );
  } else if (setup?.state === "failed") {
    connection = `The app couldn't set up the region: ${setup.error}`;
  } else if (
    subscription &&
    region &&
    (setup?.state === "ready" ||
      (!setup && stored?.subscriptionId === subscriptionId && stored.region === region))
  ) {
    connection = (
      <>
        <span className="dot" aria-hidden="true" />
        <span>
          Connected to <strong>{subscription.name}</strong>
        </span>
      </>
    );
  }

  return (
    <form className="settings-form" onSubmit={save} noValidate>
      <header className="dialog-header">
        <h2 id="settings-title">Settings</h2>
      </header>

      <div className="dialog-body">
        {failure && (
          <p className="banner error" role="alert">
            {failure}
          </p>
        )}

        <section aria-labelledby={field("azure")}>
          <h3 id={field("azure")}>Azure</h3>
          {azure === "checking" ? (
            <p className="muted">Checking your Azure CLI sign-in…</p>
          ) : !azure.signedIn ? (
            <div className="signin">
              <p>
                The app uses your Azure CLI sign-in, and never asks for an Azure password or key.{" "}
                {withCode(azure.help)}
              </p>
              <button type="button" onClick={() => setChecks((n) => n + 1)}>
                Check again
              </button>
            </div>
          ) : (
            <>
              <p className="muted">
                Signed in with the Azure CLI as {azure.account.displayName}. The app never asks for
                an Azure password or key.
              </p>
              <div className="field">
                <label htmlFor={field("subscription")}>Subscription</label>
                <select
                  id={field("subscription")}
                  value={subscriptionId}
                  aria-describedby={describedBy("subscriptionId", false)}
                  onChange={(e) => {
                    edited();
                    setSetup(null);
                    setSubscriptionId(e.target.value);
                  }}
                >
                  <option value="">Choose a subscription</option>
                  {subscriptions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                {errorOf("subscriptionId")}
              </div>
              <div className="field">
                <label htmlFor={field("region")}>Region</label>
                <select
                  id={field("region")}
                  value={region}
                  disabled={!subscriptionId}
                  aria-describedby={describedBy("region", false)}
                  onChange={(e) => {
                    edited();
                    setSetup(null);
                    setRegion(e.target.value);
                  }}
                >
                  <option value="">Choose a region</option>
                  {regionList.map((r) => (
                    <option key={r.name} value={r.name}>
                      {r.displayName}
                    </option>
                  ))}
                </select>
                {errorOf("region")}
              </div>
              <div className="field">
                <label htmlFor={field("vmSize")}>VM size</label>
                <select
                  id={field("vmSize")}
                  value={vmSize}
                  disabled={!region}
                  aria-describedby={describedBy("vmSize")}
                  onChange={(e) => {
                    edited();
                    setVmSize(e.target.value);
                  }}
                >
                  <option value="">Choose a size</option>
                  {sizeList.map((s) => (
                    <option key={s.name} value={s.name}>
                      {s.name}: {s.vcpus} vCPUs, {s.memoryGb} GB{s.suggested ? " (suggested)" : ""}
                    </option>
                  ))}
                </select>
                <p className="hint" id={field("vmSize-hint")}>
                  For each new session. 8 vCPUs and 32 GB fits most builds and tests.
                </p>
                {errorOf("vmSize")}
              </div>
              <div className="connection" role="status">
                {connection}
              </div>
            </>
          )}
          <div className="field">
            <label htmlFor={field("idle")}>Idle limit (minutes)</label>
            <input
              id={field("idle")}
              className="short"
              type="number"
              inputMode="numeric"
              min={IDLE_MINUTES_MIN}
              max={IDLE_MINUTES_MAX}
              step={1}
              value={idle}
              aria-describedby={describedBy("idleMinutes")}
              onChange={(e) => {
                edited();
                setIdle(e.target.value);
              }}
            />
            <p className="hint" id={field("idleMinutes-hint")}>
              A session&apos;s VM stops itself after this long with no app connected and Claude Code
              waiting for input. Its disk and work are kept: select its tab to resume.
            </p>
            {errorOf("idleMinutes")}
          </div>
        </section>

        <section aria-labelledby={field("credentials")}>
          <h3 id={field("credentials")}>Credentials</h3>
          {!keyring && secrets?.reason && (
            <p className="banner error" role="alert">
              {secrets.reason}
            </p>
          )}
          <p className="muted">
            Kept encrypted with this computer&apos;s keychain. On a session&apos;s VM they&apos;re
            only in memory, never on its disk.
          </p>
          <fieldset className="field">
            <legend>Claude Code</legend>
            <label className="choice">
              <input
                type="radio"
                name={field("claudeAuth")}
                checked={claudeAuth === "subscription"}
                disabled={!keyring}
                aria-describedby={field("subscription-hint")}
                onChange={() => {
                  edited();
                  setClaudeAuth("subscription");
                }}
              />
              My Claude subscription
            </label>
            <p className="hint choice-hint" id={field("subscription-hint")}>
              {SUBSCRIPTION_HINT}
            </p>
            <label className="choice">
              <input
                type="radio"
                name={field("claudeAuth")}
                checked={claudeAuth === "api-key"}
                disabled={!keyring}
                onChange={() => {
                  edited();
                  setClaudeAuth("api-key");
                }}
              />
              An Anthropic API key
            </label>
            {claudeAuth === "api-key" && (
              <div className="field nested">
                <label htmlFor={field("apiKey")}>Anthropic API key</label>
                <input
                  id={field("apiKey")}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={!keyring}
                  value={apiKey}
                  placeholder={
                    secrets?.set.anthropicApiKey ? "Type a new key to replace it" : "sk-ant-…"
                  }
                  aria-describedby={describedBy("apiKey")}
                  onChange={(e) => {
                    edited();
                    setApiKey(e.target.value);
                  }}
                />
                <p className="hint" id={field("apiKey-hint")}>
                  {secrets?.set.anthropicApiKey ? "API key saved." : "No API key saved."} Claude
                  Code in each session uses it. A key in a workspace with a spend limit is best:
                  anything running in a session can read it.
                </p>
                {errorOf("apiKey")}
              </div>
            )}
          </fieldset>

          <fieldset className="field">
            <legend>GitHub</legend>
            <label className="choice">
              <input
                type="radio"
                name={field("githubAuth")}
                checked={githubAuth === "token"}
                onChange={() => {
                  edited();
                  setGithubAuth("token");
                }}
              />
              A token
            </label>
            <label className="choice">
              <input
                type="radio"
                name={field("githubAuth")}
                checked={githubAuth === "gh-cli"}
                onChange={() => {
                  edited();
                  setGithubAuth("gh-cli");
                }}
              />
              <span>
                My GitHub CLI sign-in (<code>gh</code>)
              </span>
            </label>
            {githubAuth === "token" ? (
              <div className="field nested">
                <label htmlFor={field("token")}>GitHub token</label>
                <input
                  id={field("token")}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={!keyring}
                  value={token}
                  placeholder={
                    secrets?.set.githubToken ? "Type a new token to replace it" : "github_pat_…"
                  }
                  aria-describedby={describedBy("token")}
                  onChange={(e) => {
                    edited();
                    setToken(e.target.value);
                  }}
                />
                <p className="hint" id={field("token-hint")}>
                  {secrets?.set.githubToken ? "Token saved." : "No token saved."} A fine-grained
                  token with read and write access to Contents, on only the repositories you work
                  on, limits what a session can reach.
                </p>
                {errorOf("token")}
              </div>
            ) : (
              <p className="hint">
                Each session gets the token <code>gh auth token</code> gives when it starts.
              </p>
            )}
          </fieldset>
        </section>

        <section aria-labelledby={field("env")}>
          <h3 id={field("env")}>Environment variables for sessions</h3>
          <p className="muted">
            {secrets?.set.sessionEnv ? "Variables saved" : "No variables saved"}. Claude Code sees
            them in every new session. They&apos;re kept like the credentials
            {secrets?.set.sessionEnv && ", and saving with variables listed here replaces them"}.
          </p>
          {rows.map((row, i) => (
            <div className="env-row" key={row.id}>
              <input
                aria-label={`Variable ${i + 1} name`}
                className="env-name"
                autoComplete="off"
                spellCheck={false}
                placeholder="NAME"
                disabled={!keyring}
                value={row.name}
                aria-invalid={!!errors[`env-${row.id}`]}
                onChange={(e) => {
                  edited();
                  setRows(rows.map((r) => (r.id === row.id ? { ...r, name: e.target.value } : r)));
                }}
              />
              <input
                aria-label={`Variable ${i + 1} value`}
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="value"
                disabled={!keyring}
                value={row.value}
                onChange={(e) => {
                  edited();
                  setRows(rows.map((r) => (r.id === row.id ? { ...r, value: e.target.value } : r)));
                }}
              />
              <button
                type="button"
                className="icon"
                aria-label={`Remove variable ${i + 1}`}
                onClick={() => {
                  edited();
                  setRows(rows.filter((r) => r.id !== row.id));
                }}
              >
                ×
              </button>
              {errors[`env-${row.id}`] && <p className="field-error">{errors[`env-${row.id}`]}</p>}
            </div>
          ))}
          {errors.env && (
            <p className="field-error" role="alert">
              {errors.env}
            </p>
          )}
          <div className="row-actions">
            <button
              type="button"
              disabled={!keyring}
              onClick={() => {
                edited();
                setRows([...rows, { id: nextRow.current++, name: "", value: "" }]);
              }}
            >
              Add variable
            </button>
            {secrets?.set.sessionEnv && rows.length === 0 && (
              <button type="button" disabled={!keyring} onClick={() => void clearVariables()}>
                Clear saved variables
              </button>
            )}
          </div>
        </section>
      </div>

      <footer className="dialog-footer">
        <p className="saved" aria-live="polite">
          {saved ? "Saved." : ""}
        </p>
        <button type="button" onClick={close}>
          Close
        </button>
        <button type="submit" className="primary" disabled={saving || !stored}>
          {saving ? "Saving…" : "Save"}
        </button>
      </footer>
    </form>
  );
}
