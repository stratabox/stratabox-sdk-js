/**
 * Local multi-edge StrataBox cluster manager (`localCluster()` / `LocalCluster`).
 */

export {
  ENV_STRATABOX_AGENT_BIN,
  ENV_STRATABOX_DAEMON_BIN,
  discoverAgentBinary,
  discoverDaemonBinary,
  type ClusterReadyManifest,
  type LocalClusterOptions,
} from "./local_cluster/discovery.js";
export { LocalCluster, localCluster } from "./local_cluster/cluster.js";
