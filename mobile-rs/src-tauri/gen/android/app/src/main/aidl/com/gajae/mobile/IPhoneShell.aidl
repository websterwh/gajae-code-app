package com.gajae.mobile;

import android.os.ParcelFileDescriptor;

interface IPhoneShell {
  /** Blocks until the command ends. Returns the JSON reply for the agent. */
  String run(String id, String command, long timeoutMs) = 1;

  oneway void cancel(String id) = 2;

  boolean enableAccessibility(String component, int userId) = 3;

  /** Streams an APK file descriptor into Android's package installer via shell. */
  String installApk(in ParcelFileDescriptor apk, long sizeBytes, int userId) = 4;

  /** Shizuku's own transaction (16777115) for stopping a user service. */
  void destroy() = 16777114;
}
