import { expect } from "vitest";
import type {
  AccountSettings,
  CloudProvider,
  SessionVmSpec,
} from "../../src/core/providers/provider";

export interface ContractContext {
  provider: CloudProvider;
  account: AccountSettings;
  /** The computer's public IP, for the SSH rule. */
  ip: string;
  spec(sessionId: string): SessionVmSpec;
  /** Stops a VM the way its idle check would. */
  stop(sessionId: string): Promise<void>;
}

/**
 * What every cloud provider must do for the session manager. The fake runs it in the integration
 * tests; the live test runs it against Azure.
 */
export async function checkProviderContract(
  ctx: ContractContext,
  sessionId: string,
): Promise<void> {
  const { provider, account } = ctx;
  expect(await provider.prepareAccount(account, ctx.ip)).toEqual({ ok: true });

  const created = await provider.createSessionVm(ctx.spec(sessionId));
  expect(created).toMatchObject({ sessionId, powerState: "running" });
  expect(created.publicIp).toBeTruthy();

  const listed = await provider.listSessionVms(account);
  expect(listed.map((v) => v.sessionId)).toContain(sessionId);
  expect(await provider.getSessionVm(account, sessionId)).toMatchObject({
    sessionId,
    powerState: "running",
  });
  // Spec 0001 AC-12, AC-13: the list holds only this owner's VMs, but get, start and delete find a
  // session's VM by its name in this installation's resource group, whichever sign-in made it, as
  // Azure does. So a change of Azure sign-in never hides a session the app has a record of.
  const otherOwner = { ...account, ownerId: "99999999-0000-0000-0000-000000000000" };
  expect((await provider.listSessionVms(otherOwner)).map((v) => v.sessionId)).not.toContain(
    sessionId,
  );
  expect(await provider.getSessionVm(otherOwner, sessionId)).toMatchObject({ sessionId });

  await ctx.stop(sessionId);
  await expect
    .poll(async () => (await provider.getSessionVm(account, sessionId))?.powerState, {
      timeout: 600_000,
      interval: 1_000,
    })
    .toBe("stopped");

  const started = await provider.startSessionVm(account, sessionId);
  expect(started).toMatchObject({ sessionId, powerState: "running" });

  await provider.deleteSessionVm(account, sessionId);
  expect(await provider.getSessionVm(account, sessionId)).toBeUndefined();
  expect((await provider.listSessionVms(account)).map((v) => v.sessionId)).not.toContain(sessionId);
  // Deleting again is not an error.
  await provider.deleteSessionVm(account, sessionId);
}
