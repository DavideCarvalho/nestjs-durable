export {
  appScopedGateway,
  type ConsoleAppGrant,
  ConsoleAppScopeInterceptor,
  currentConsoleApps,
  grantedApps,
  withConsoleApps,
} from './app-scope.js';
export * from './console-authorize.js';
export * from './console-shell.js';
export {
  AVIARY_CONSOLES_SLOT,
  type AviaryConsoleDecision,
  type AviaryConsoleEntry,
  type AviaryConsoleIcon,
  type AviaryConsoleRegistry,
  type AviaryConsoleSearchHit,
  CONSOLE_PROBE_TIMEOUT_MS,
  CONSOLE_SEARCH_HITS,
  type ConsoleSearchResults,
  DURABLE_CONSOLE_ID,
  DurableConsoleRegistration,
  DurableConsolesController,
  listVisibleConsoles,
  registerAviaryConsole,
  searchConsoles,
  type VisibleConsole,
  type VisibleConsoles,
} from './console-switcher.js';
export * from './dashboard.service.js';
// Developer tools over MCP (the agent's dev endpoint) and the console switcher.
export {
  DEV_TOOLS_SLOT,
  type DevToolCall,
  type DevToolInputProperty,
  type DevToolInputSchema,
  type DevToolsDecision,
  type DurableDevTool,
  DurableDevToolsRegistration,
  durableDevTools,
  MAX_RUN_IDS,
} from './dev-tools.js';
export * from './durable-api.controller.js';
export * from './durable-dashboard.module.js';
export * from './durable-ui.controller.js';
// Federated console: one console showing several apps' runs (see `federation`).
export {
  currentFederatedApp,
  DASHBOARD_FEDERATION,
  type DurableConsoleFederation,
  FEDERATED_APP_HEADER,
  FEDERATED_APP_PARAM,
  type FederatedConsoleApp,
} from './federation.js';
export { DASHBOARD_SHELL } from './tokens.js';
