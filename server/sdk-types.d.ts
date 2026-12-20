// `@gajae-code/coding-agent/dist/types/config/model-registry.d.ts` imports
// `ModelPresetRegistryDependencies` with an extensionless relative path, which
// TypeScript's `NodeNext` resolution leaves unresolved (skipLibCheck hides it).
// Re-expose `agentDir` on `ModelRegistryDependencies` to match the runtime
// signature in `src/config/model-registry.ts`.
declare module '@gajae-code/coding-agent/config/model-registry' {
  interface ModelRegistryDependencies {
    agentDir?: string;
  }
}
export {};
