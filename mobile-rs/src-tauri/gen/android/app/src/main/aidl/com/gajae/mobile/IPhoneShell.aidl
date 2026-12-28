package com.gajae.mobile;

interface IPhoneShell {
  /** Blocks until the command ends. Returns the JSON reply for the agent. */
  String run(String id, String command, long timeoutMs) = 1;

  oneway void cancel(String id) = 2;

  boolean enableAccessibility(String component, int userId) = 3;

  /** Shizuku's own transaction (16777115) for stopping a user service. */
  void destroy() = 16777114;
}
