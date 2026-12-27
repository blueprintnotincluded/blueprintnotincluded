// Past this, draw without what is missing rather than never draw at all.
const TIMEOUT_MS = 15000;

/** What the sprites under `root` draw from that PIXI cannot draw yet. */
function pendingTextures(root: any): any[] {
  const pending = new Set<any>();
  const visit = (node: any) => {
    const baseTexture = node.texture?.baseTexture;
    // A valid texture can still be decoding: PIXI 5 draws nothing until the
    // bitmap is made, and `_process` is its promise for that.
    if (
      baseTexture != null &&
      (baseTexture.valid === false || baseTexture.resource?._process != null)
    )
      pending.add(baseTexture);
    for (const child of node.children ?? []) visit(child);
  };
  visit(root);
  return [...pending];
}

async function textureReady(
  baseTexture: any,
  onCleanUp: (cleanUp: () => void) => void,
): Promise<boolean> {
  // An image that already failed reports nothing more.
  const image = baseTexture.resource?.source;
  if (!baseTexture.valid && image?.complete && image.naturalWidth === 0)
    return false;

  if (!baseTexture.valid)
    await new Promise<void>((resolve) => {
      // Both go, whichever fires: the texture outlives this wait.
      const done = () => {
        baseTexture.off("loaded", done);
        baseTexture.off("error", done);
        resolve();
      };
      baseTexture.once("loaded", done);
      baseTexture.once("error", done);
      onCleanUp(done);
    });
  await baseTexture.resource?._process;
  return baseTexture.valid;
}

/**
 * Resolves once every image used under `root` can be drawn, has failed, or has
 * taken too long: true when all of them can be drawn. Null when there is nothing
 * to wait for.
 */
export function waitForTextures(root: any): Promise<boolean> | null {
  const pending = pendingTextures(root);
  if (pending.length == 0) return null;

  const cleanUps: (() => void)[] = [];
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), TIMEOUT_MS);
  });
  return Promise.race([
    Promise.allSettled(
      pending.map((texture) =>
        textureReady(texture, (cleanUp) => cleanUps.push(cleanUp)),
      ),
    ).then((results) =>
      results.every((result) => result.status == "fulfilled" && result.value),
    ),
    timeout,
  ]).finally(() => {
    clearTimeout(timer);
    cleanUps.forEach((cleanUp) => cleanUp());
  });
}
