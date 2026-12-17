import { describe, expect, it } from "vitest";
import { getIdentity, ghCliToken, listPushableRepos } from "./github";

const TOKEN = "github_pat_11EXAMPLE0example_EXAMPLE";

function repo(fullName: string, push: boolean) {
  return { full_name: fullName, permissions: { admin: false, push, pull: true } };
}

function fakeFetch(pages: Record<string, { body: unknown; link?: string; status?: number }>) {
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
    const page = pages[url];
    if (!page) return new Response("Not Found", { status: 404 });
    return new Response(JSON.stringify(page.body), {
      status: page.status ?? 200,
      headers: page.link ? { link: page.link } : {},
    });
  };
  return { fetch: fetch as typeof globalThis.fetch, requests };
}

const PAGE1 =
  "https://api.github.com/user/repos?per_page=100&sort=pushed&affiliation=owner%2Ccollaborator%2Corganization_member";
const PAGE2 = "https://api.github.com/user/repositories?page=2";

describe("GitHub repos", () => {
  // Spec 0001 AC-4: the New session dialog lists the repos the token can push to
  it("lists the repos the token can push to, through every page", async () => {
    const { fetch, requests } = fakeFetch({
      [PAGE1]: {
        body: [repo("o/a", true), repo("o/readonly", false)],
        link: `<${PAGE2}>; rel="next", <${PAGE2}>; rel="last"`,
      },
      [PAGE2]: { body: [repo("p/b", true)] },
    });
    expect(await listPushableRepos(TOKEN, undefined, { fetch })).toEqual([
      { fullName: "o/a" },
      { fullName: "p/b" },
    ]);
    expect(requests.map((r) => r.url)).toEqual([PAGE1, PAGE2]);
    expect(requests[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(requests[0]!.headers.accept).toBe("application/vnd.github+json");
  });

  it("filters by a search, ignoring case", async () => {
    const { fetch } = fakeFetch({
      [PAGE1]: { body: [repo("o/Alpha", true), repo("o/beta", true)] },
    });
    expect(await listPushableRepos(TOKEN, "ALP", { fetch })).toEqual([{ fullName: "o/Alpha" }]);
  });

  it("follows only GitHub's own next links", async () => {
    const { fetch, requests } = fakeFetch({
      [PAGE1]: { body: [repo("o/a", true)], link: '<https://evil.example/steal>; rel="next"' },
    });
    await expect(listPushableRepos(TOKEN, undefined, { fetch })).rejects.toThrow(/next page/);
    expect(requests).toHaveLength(1);
  });

  it("says when the token is refused, without repeating it", async () => {
    const { fetch } = fakeFetch({ [PAGE1]: { body: { message: "Bad credentials" }, status: 401 } });
    const error = await listPushableRepos(TOKEN, undefined, { fetch }).catch((e: Error) => e);
    expect(String(error)).toMatch(/refused/);
    expect(String(error)).not.toContain(TOKEN);
  });
});

describe("GitHub identity", () => {
  // Spec 0001 AC-5: commits carry the Developer's name and GitHub no-reply email
  it("gives the name and the no-reply email", async () => {
    const { fetch } = fakeFetch({
      "https://api.github.com/user": { body: { login: "ada", id: 1234, name: "Ada Lovelace" } },
    });
    expect(await getIdentity(TOKEN, { fetch })).toEqual({
      login: "ada",
      name: "Ada Lovelace",
      email: "1234+ada@users.noreply.github.com",
    });
  });

  it("uses the login when there's no name", async () => {
    const { fetch } = fakeFetch({
      "https://api.github.com/user": { body: { login: "ada", id: 1234, name: null } },
    });
    expect(await getIdentity(TOKEN, { fetch })).toMatchObject({ name: "ada" });
  });
});

describe("the GitHub CLI's token", () => {
  // Spec 0001 AC-3: "Use my GitHub CLI sign-in" reads gh's token
  it("reads the token from gh auth token", async () => {
    const calls: string[][] = [];
    const result = await ghCliToken(async (args) => {
      calls.push(args);
      return { code: 0, stdout: `${TOKEN}\n`, stderr: "" };
    });
    expect(result).toEqual({ ok: true, token: TOKEN });
    expect(calls).toEqual([["auth", "token", "--hostname", "github.com"]]);
  });

  it("says to install gh or paste a token when gh is missing", async () => {
    const result = await ghCliToken(async () => {
      throw Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
    });
    expect(result).toMatchObject({ ok: false, reason: "not-installed" });
    expect(!result.ok && result.help).toMatch(/cli\.github\.com/);
    expect(!result.ok && result.help).toMatch(/token/);
  });

  it("says to run gh auth login when gh isn't signed in", async () => {
    const result = await ghCliToken(async () => ({
      code: 1,
      stdout: "",
      stderr: "no oauth token found for github.com\n",
    }));
    expect(result).toMatchObject({ ok: false, reason: "not-signed-in" });
    expect(!result.ok && result.help).toMatch(/gh auth login/);
  });
});
