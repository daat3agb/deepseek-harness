// macOS 12+ monotonic clock & duration replacing macOS 13+ Swift.ContinuousClock / Swift.Duration.
import Darwin
import Foundation

struct MonotonicDuration: Hashable, Comparable, Sendable, AdditiveArithmetic {
    let nanoseconds: Int64

    init(nanoseconds: Int64) {
        self.nanoseconds = nanoseconds
    }

    static let zero = MonotonicDuration(nanoseconds: 0)

    static func seconds(_ value: Int) -> MonotonicDuration {
        MonotonicDuration(nanoseconds: Int64(value) * 1_000_000_000)
    }

    static func seconds(_ value: Int64) -> MonotonicDuration {
        MonotonicDuration(nanoseconds: value * 1_000_000_000)
    }

    static func seconds(_ value: Double) -> MonotonicDuration {
        guard value.isFinite else { return MonotonicDuration(nanoseconds: value > 0 ? .max : .min) }
        let scaled = (value * 1_000_000_000.0).rounded()
        if scaled >= Double(Int64.max) { return MonotonicDuration(nanoseconds: .max) }
        if scaled <= Double(Int64.min) { return MonotonicDuration(nanoseconds: .min) }
        return MonotonicDuration(nanoseconds: Int64(scaled))
    }

    static func milliseconds(_ value: Int) -> MonotonicDuration {
        MonotonicDuration(nanoseconds: Int64(value) * 1_000_000)
    }

    static func milliseconds(_ value: Int64) -> MonotonicDuration {
        MonotonicDuration(nanoseconds: value * 1_000_000)
    }

    static func milliseconds(_ value: Double) -> MonotonicDuration {
        seconds(value / 1_000.0)
    }

    static func microseconds(_ value: Int) -> MonotonicDuration {
        MonotonicDuration(nanoseconds: Int64(value) * 1_000)
    }

    static func nanoseconds(_ value: Int64) -> MonotonicDuration {
        MonotonicDuration(nanoseconds: value)
    }

    var components: (seconds: Int64, attoseconds: Int64) {
        let secs = nanoseconds / 1_000_000_000
        let remNs = nanoseconds % 1_000_000_000
        return (secs, remNs * 1_000_000_000)
    }

    static func < (lhs: MonotonicDuration, rhs: MonotonicDuration) -> Bool {
        lhs.nanoseconds < rhs.nanoseconds
    }

    static func + (lhs: MonotonicDuration, rhs: MonotonicDuration) -> MonotonicDuration {
        MonotonicDuration(nanoseconds: lhs.nanoseconds &+ rhs.nanoseconds)
    }

    static func - (lhs: MonotonicDuration, rhs: MonotonicDuration) -> MonotonicDuration {
        MonotonicDuration(nanoseconds: lhs.nanoseconds &- rhs.nanoseconds)
    }

    static func * (lhs: MonotonicDuration, rhs: Int) -> MonotonicDuration {
        MonotonicDuration(nanoseconds: lhs.nanoseconds * Int64(rhs))
    }

    static func * (lhs: Int, rhs: MonotonicDuration) -> MonotonicDuration {
        rhs * lhs
    }

    static func * (lhs: MonotonicDuration, rhs: Double) -> MonotonicDuration {
        MonotonicDuration.seconds((Double(lhs.nanoseconds) / 1_000_000_000.0) * rhs)
    }

    static func / (lhs: MonotonicDuration, rhs: MonotonicDuration) -> Double {
        Double(lhs.nanoseconds) / Double(rhs.nanoseconds)
    }

    static func / (lhs: MonotonicDuration, rhs: Int) -> MonotonicDuration {
        MonotonicDuration(nanoseconds: lhs.nanoseconds / Int64(rhs))
    }

    static func / (lhs: MonotonicDuration, rhs: Double) -> MonotonicDuration {
        MonotonicDuration.seconds((Double(lhs.nanoseconds) / 1_000_000_000.0) / rhs)
    }
}

struct MonotonicClock: Sendable {
    struct Instant: Hashable, Comparable, Sendable {
        let monotonicNanoseconds: UInt64

        static var now: Instant {
            Instant(monotonicNanoseconds: clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW))
        }

        func advanced(by duration: MonotonicDuration) -> Instant {
            if duration.nanoseconds >= 0 {
                let delta = UInt64(duration.nanoseconds)
                let (sum, overflow) = monotonicNanoseconds.addingReportingOverflow(delta)
                return Instant(monotonicNanoseconds: overflow ? .max : sum)
            } else {
                let delta = UInt64(duration.nanoseconds == .min ? Int64.max : -duration.nanoseconds)
                return Instant(monotonicNanoseconds: monotonicNanoseconds > delta ? monotonicNanoseconds - delta : 0)
            }
        }

        func duration(to other: Instant) -> MonotonicDuration {
            if other.monotonicNanoseconds >= monotonicNanoseconds {
                let diff = other.monotonicNanoseconds - monotonicNanoseconds
                return MonotonicDuration(nanoseconds: diff >= UInt64(Int64.max) ? .max : Int64(diff))
            } else {
                let diff = monotonicNanoseconds - other.monotonicNanoseconds
                return MonotonicDuration(nanoseconds: diff >= UInt64(Int64.max) ? .min : -Int64(diff))
            }
        }

        static func < (lhs: Instant, rhs: Instant) -> Bool {
            lhs.monotonicNanoseconds < rhs.monotonicNanoseconds
        }

        static func + (lhs: Instant, rhs: MonotonicDuration) -> Instant {
            lhs.advanced(by: rhs)
        }

        static func - (lhs: Instant, rhs: MonotonicDuration) -> Instant {
            lhs.advanced(by: MonotonicDuration(nanoseconds: rhs.nanoseconds == .min ? .max : -rhs.nanoseconds))
        }

        static func - (lhs: Instant, rhs: Instant) -> MonotonicDuration {
            rhs.duration(to: lhs)
        }

        static func += (lhs: inout Instant, rhs: MonotonicDuration) {
            lhs = lhs.advanced(by: rhs)
        }

        static func -= (lhs: inout Instant, rhs: MonotonicDuration) {
            lhs = lhs - rhs
        }
    }

    static var now: Instant { Instant.now }
    var now: Instant { Instant.now }

    func sleep(for duration: MonotonicDuration) async throws {
        try await monotonicSleep(for: duration)
    }

    func sleep(until deadline: Instant) async throws {
        try await monotonicSleep(until: deadline)
    }
}

func monotonicSleep(for duration: MonotonicDuration) async throws {
    if duration.nanoseconds <= 0 {
        try Task.checkCancellation()
        return
    }
    try await Task.sleep(nanoseconds: UInt64(duration.nanoseconds))
}

func monotonicSleep(until deadline: MonotonicClock.Instant) async throws {
    while true {
        try Task.checkCancellation()
        let remaining = deadline - MonotonicClock.now
        if remaining.nanoseconds <= 0 { return }
        try await Task.sleep(nanoseconds: UInt64(remaining.nanoseconds))
    }
}
