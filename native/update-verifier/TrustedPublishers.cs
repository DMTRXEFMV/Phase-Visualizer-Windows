// Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT
// Build-time trust configuration. Never read publisher pins from command-line arguments.
internal static class TrustedPublishers
{
    internal static readonly string[] Sha256 = Array.Empty<string>();
    internal const string Product = "Phase Visualizer";
}
