/**
 * Whether a NATS server requires TLS on its client port. The hub and system agents can be
 * reached from other hosts, so they do. Other agents serve clients on their own host in
 * plain text. This is the only place that decides it, for each server.
 */
function requiresClientTls ({ isHub = false, isSystem = false } = {}) {
  return !!(isHub || isSystem)
}

module.exports = {
  requiresClientTls
}
