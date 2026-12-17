/* Compatibility re-export — the built-in provider registry lives in
 * `lib/providers/registry.ts` and is imported by the app via this module. */
export { PROVIDERS, providerById, searchProviders, type ProviderDef } from "./providers/registry";
