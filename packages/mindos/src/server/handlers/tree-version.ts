import { json, privateCacheHeaders, type MindosServerResponse } from '../response.js';

export type TreeVersionHandlerServices = {
  getTreeVersion(): number;
};

export type TreeVersionPayload = {
  v: number;
};

export function handleTreeVersion(services: TreeVersionHandlerServices): MindosServerResponse<TreeVersionPayload> {
  return json({ v: services.getTreeVersion() }, {
    headers: privateCacheHeaders(0),
  });
}

/**
 * `POST /api/tree-version`: the sidebar's force refresh — drop the tree cache,
 * then answer like GET. The Product Server drops its own tree cache; the Web
 * host refreshes through its knowledge-write hook (a tree-shape change drops
 * every lib/fs cache). The Web host deliberately leaves `invalidateTreeCache`
 * unset: the app calls it after every mutating request, and a full Web cache
 * drop there would bump the tree version on unrelated writes.
 */
export function handleTreeVersionRefresh(
  services: TreeVersionHandlerServices & {
    invalidateTreeCache?(): void;
    knowledgeWrites?: { onChanged?(change: { treeChanged: boolean; paths: string[] }): void };
  },
): MindosServerResponse<TreeVersionPayload> {
  services.invalidateTreeCache?.();
  services.knowledgeWrites?.onChanged?.({ treeChanged: true, paths: [] });
  return handleTreeVersion(services);
}
