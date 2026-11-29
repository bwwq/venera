import 'dart:math';

/// Pure Dart retry and backoff policy shared by download tasks and tests.
class DownloadRetryPolicy {
  static const int defaultImageMaxRetries = 5;
  static const int defaultTaskCooldownRetries = 2;
  static const List<Duration> taskCooldownDurations = [
    Duration(seconds: 20),
    Duration(seconds: 45),
  ];

  static final Random _random = Random();

  /// Returns true if [error] looks like a transient server/network error
  /// worth retrying with backoff (e.g. HTTP 5xx, 429, timeouts, connection drops).
  static bool isTransientError(Object error) {
    final msg = error.toString().toLowerCase();

    // Clearly non-transient client/permission errors.
    if (msg.contains('status code: 401') ||
        msg.contains('status code 401') ||
        msg.contains('status code: 403') ||
        msg.contains('status code 403') ||
        msg.contains('status code: 404') ||
        msg.contains('status code 404') ||
        msg.contains('status code: 410') ||
        msg.contains('status code 410') ||
        msg.contains('login required') ||
        msg.contains('no permission')) {
      return false;
    }

    // Transient HTTP status codes & network/server failures.
    if (RegExp(r'status(?:\s+code)?[:\s]+(?:408|429|5\d\d)\b').hasMatch(msg) ||
        msg.contains('server-side error') ||
        msg.contains('timeout') ||
        msg.contains('timed out') ||
        msg.contains('connection') ||
        msg.contains('socket') ||
        msg.contains('handshake') ||
        msg.contains('reset by peer') ||
        msg.contains('closed before') ||
        msg.contains('eof') ||
        msg.contains('temporarily') ||
        msg.contains('509') ||
        msg.contains('empty response') ||
        msg.contains('empty image stream') ||
        msg.contains('too many requests')) {
      return true;
    }

    // Default to transient for unknown IO/network exceptions from sources.
    return true;
  }

  /// Computes exponential backoff with jitter:
  /// attempt 0 -> ~2s, 1 -> ~4s, 2 -> ~8s, 3 -> ~16s, 4 -> ~25s (capped).
  static Duration backoffDelay(
    int attempt, {
    Duration base = const Duration(seconds: 2),
    Duration maxDelay = const Duration(seconds: 25),
    double? jitterRatio,
  }) {
    final safeAttempt = attempt < 0 ? 0 : attempt;
    final multiplier = 1 << (safeAttempt > 10 ? 10 : safeAttempt);
    final rawMs = base.inMilliseconds * multiplier;
    final cappedMs = rawMs > maxDelay.inMilliseconds ? maxDelay.inMilliseconds : rawMs;
    final ratio = jitterRatio ?? _random.nextDouble();
    final jitterMs = (cappedMs * 0.25 * ratio).round();
    return Duration(milliseconds: cappedMs + jitterMs);
  }

  static Duration cooldownForRound(int round) {
    if (round < 0) return taskCooldownDurations.first;
    if (round >= taskCooldownDurations.length) {
      return taskCooldownDurations.last;
    }
    return taskCooldownDurations[round];
  }
}
