export declare const SDK_PACKAGE = "@anthropic-ai/claude-agent-sdk";
/** Whether summaries have a `claude` to run: the SDK's copy or the user's own. */
export declare function hasClaude(nodeModules: string): boolean;
/** Path to hand the SDK, undefined to let it use its own copy, or null when there is no claude at all. */
export declare function claudeExecutable(pluginRoot: string): string | null | undefined;
/**
 * Delete the SDK's copy when the user's own `claude` can replace it. Returns
 * whether it was deleted. The whole package folder goes, so a later
 * `npm install` restores it if needed.
 */
export declare function removeBundledClaude(pluginRoot: string): boolean;
