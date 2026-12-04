// Base64 payload helpers shared by the browser dashboard and the server.
//
// Moved here from distribution/comfy-dashboard/src/frontend/features/workflow/
// components/utils/pod-utils.ts (where it sat beside purely UI pod helpers)
// because the server-side stream capture needs the SAME byte-size math for
// captured media results. One implementation keeps dashboard previews and
// persisted generation result metadata in agreement.

/** Approximate byte size of a base64 payload (accounts for padding). */
export function base64ByteSize(b64: string): number {
    const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}
