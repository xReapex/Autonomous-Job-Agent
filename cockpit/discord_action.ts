export type SelectionResult = "unauthorized" | "missing" | "recorded";

type SelectionInput = {
  actorUserId: string;
  authorizedUserId: string;
  number: number;
};

type SelectionDependencies = {
  markApplied: (number: number) => Promise<boolean>;
  acknowledge: () => Promise<void>;
  confirm: (message: string) => Promise<void>;
  deny: () => Promise<void>;
};

export function isAuthorizedPrincipal(actorUserId: string, authorizedUserId: string): boolean {
  return Boolean(authorizedUserId) && actorUserId === authorizedUserId;
}

/**
 * Handle the side effects behind a Discord ✅ button.
 * Authorization is fail-closed. A click records what the user already did; it never
 * starts an application agent.
 */
export async function applySelection(
  input: SelectionInput,
  deps: SelectionDependencies,
): Promise<SelectionResult> {
  if (!isAuthorizedPrincipal(input.actorUserId, input.authorizedUserId)) {
    await deps.deny();
    return "unauthorized";
  }

  const picked = await deps.markApplied(input.number);
  await deps.acknowledge();
  if (!picked) {
    await deps.confirm(`⚠️ L’offre #${input.number} n’est plus disponible dans ce rapport.`);
    return "missing";
  }

  return "recorded";
}
