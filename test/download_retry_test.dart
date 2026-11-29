import 'package:flutter_test/flutter_test.dart';
import 'package:venera/network/download_retry.dart';

void main() {
  group('DownloadRetryPolicy.isTransientError', () {
    test('recognizes HTTP 5xx, 429, 408 and network drops as transient', () {
      expect(
        DownloadRetryPolicy.isTransientError(
          'DioException[bad response]: Invalid Status Code: 500. This is server-side error',
        ),
        isTrue,
      );
      expect(
        DownloadRetryPolicy.isTransientError('Invalid Status Code: 502'),
        isTrue,
      );
      expect(
        DownloadRetryPolicy.isTransientError('Invalid Status Code: 429'),
        isTrue,
      );
      expect(
        DownloadRetryPolicy.isTransientError('Connection reset by peer'),
        isTrue,
      );
      expect(
        DownloadRetryPolicy.isTransientError('Receive Timeout'),
        isTrue,
      );
      expect(
        DownloadRetryPolicy.isTransientError('Image quota exceeded (509)'),
        isTrue,
      );
      expect(
        DownloadRetryPolicy.isTransientError('Empty image stream'),
        isTrue,
      );
    });

    test('treats 401/403/404/410 and permission errors as non-transient', () {
      expect(
        DownloadRetryPolicy.isTransientError('Invalid Status Code: 404'),
        isFalse,
      );
      expect(
        DownloadRetryPolicy.isTransientError('Invalid Status Code: 403'),
        isFalse,
      );
      expect(
        DownloadRetryPolicy.isTransientError('Invalid Status Code: 401'),
        isFalse,
      );
      expect(
        DownloadRetryPolicy.isTransientError('Invalid status code: 410'),
        isFalse,
      );
      expect(
        DownloadRetryPolicy.isTransientError('Login required'),
        isFalse,
      );
    });
  });

  group('DownloadRetryPolicy.backoffDelay', () {
    test('grows exponentially and respects max cap', () {
      expect(
        DownloadRetryPolicy.backoffDelay(0, jitterRatio: 0.0),
        const Duration(seconds: 2),
      );
      expect(
        DownloadRetryPolicy.backoffDelay(1, jitterRatio: 0.0),
        const Duration(seconds: 4),
      );
      expect(
        DownloadRetryPolicy.backoffDelay(2, jitterRatio: 0.0),
        const Duration(seconds: 8),
      );
      expect(
        DownloadRetryPolicy.backoffDelay(3, jitterRatio: 0.0),
        const Duration(seconds: 16),
      );
      expect(
        DownloadRetryPolicy.backoffDelay(4, jitterRatio: 0.0),
        const Duration(seconds: 25),
      );
      expect(
        DownloadRetryPolicy.backoffDelay(10, jitterRatio: 0.0),
        const Duration(seconds: 25),
      );
    });

    test('adds bounded positive jitter', () {
      final d = DownloadRetryPolicy.backoffDelay(0, jitterRatio: 1.0);
      expect(d, const Duration(milliseconds: 2500));
    });
  });

  group('DownloadRetryPolicy.cooldownForRound', () {
    test('returns expected cooldown durations', () {
      expect(
        DownloadRetryPolicy.cooldownForRound(0),
        const Duration(seconds: 20),
      );
      expect(
        DownloadRetryPolicy.cooldownForRound(1),
        const Duration(seconds: 45),
      );
      expect(
        DownloadRetryPolicy.cooldownForRound(5),
        const Duration(seconds: 45),
      );
    });
  });
}
