/**
 * Handshake & capability negotiation (design §7) — the cross-ecosystem interop contract shared by the
 * adonis, nestjs (aviary) and python durable SDKs. Pure logic, no transport: the worker/control-plane
 * wiring feeds live descriptors in and acts on the result.
 */

export {
  type AnnouncedWorkflow,
  type AnnouncementEvidence,
  aggregateAnnouncements,
  announcementsOf,
  coveredTokens,
  type Disagreement,
  type HeartbeatSighting,
  observedAnnouncements,
  type WorkflowAnnouncement,
} from './announced';
export {
  type AnnouncedSchedule,
  type AnnouncedWorkflowOptions,
  CURRENT_PROTOCOL_VERSION,
  describeWorker,
  descriptorHash,
  type HeartbeatStatus,
  heartbeatStatus,
  isLegacyDescriptor,
  LEGACY_V1_CAPABILITIES,
  LEGACY_V1_PROTOCOL,
  normalizeDescriptor,
  type RawWorkerDescriptor,
  type ScheduleAnnouncement,
  type WorkerDescriptor,
  type WorkerLifecycle,
  type WorkflowRegistration,
} from './descriptor';
export {
  buildWorkflowDirectory,
  DEFAULT_PARTITION,
  type PartitionSighting,
  partitionOfToken,
  type WorkflowDirectory,
} from './directory';
export {
  type BlockedDispatch,
  controlPlaneDescriptor,
  type DispatchDiagnostics,
  type DispatchPlan,
  planDispatch,
  type RoutableDispatch,
  WorkflowBlocked,
} from './dispatch-routing';
export {
  type NegotiateOptions,
  type NegotiationOutcome,
  type NegotiationReason,
  type NegotiationResult,
  negotiate,
} from './negotiate';
export {
  type BlockedResolution,
  type CapabilityRequirement,
  canRoute,
  capableWorkers,
  missingCapabilities,
  type RoutableResolution,
  type RoutingResolution,
  requiredCapabilities,
  resolveRouting,
} from './routing';
