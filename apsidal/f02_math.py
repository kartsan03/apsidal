"""FIP-0118 calendar, gate, share split and f02 settlement in exact integers.

Scales match the protocol: shares and weights are units of 10^-18, FIL is attoFIL,
USD gate values are atto-USD. Stablecoin amounts elsewhere in the package are
6-decimal base units; `to_atto_usd` converts them.
"""

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Dict, List, Optional, Sequence, Tuple

DENOM = 10**18
FIL = 10**18
USD = 10**18

GENESIS_TIMESTAMP = 1_598_306_400
EPOCH_SECONDS = 30

# FIP-0118 sections 2.2, 2.4.2 and 3.2, mainnet values.
ACTIVATION_EPOCH = 6_470_280
EPOCHS_PER_QUARTER = 262_974
EPOCHS_PER_DAY = 2_880
POST_PERIOD = 3 * EPOCHS_PER_DAY
VERIFICATION_WINDOW = 7 * EPOCHS_PER_DAY
REGISTRATION_CUTOFF = 7 * EPOCHS_PER_DAY

# Section 3.1.1: 3,500 USD, times 2.7 for each executed gate step.
GATE_BASE_USD = 3_500
GATE_COUNT = 8

# Service stream weight once the ungated 5% to 10% ramp of quarter 1 has finished.
W2_AFTER_BOOTSTRAP = 10 * 10**16

# Largest dividend ServiceRewardsActor accepts before 10^18 scaling overflows uint256.
MAX_DIVIDEND = (2**256 - 1) // DENOM


def epoch_to_utc(epoch: int) -> str:
    stamp = datetime.fromtimestamp(GENESIS_TIMESTAMP + epoch * EPOCH_SECONDS, timezone.utc)
    return stamp.strftime("%Y-%m-%dT%H:%M:%SZ")


def quarter_start(q: int) -> int:
    return ACTIVATION_EPOCH + (q - 1) * EPOCHS_PER_QUARTER


def quarter_milestones(q: int) -> List[Dict[str, object]]:
    """Governance deadlines of quarter q. Each epoch is the first one of the next phase."""
    end = quarter_start(q + 1)
    points = (
        ("quarter_start", quarter_start(q), "First epoch measured in the quarter."),
        ("late_registration_cutoff", end - REGISTRATION_CUTOFF,
         "Registrations from this epoch on apply to the next quarter only."),
        ("quarter_end", end, "First epoch after the quarter. Posting opens."),
        ("posting_close", end + POST_PERIOD, "Posting closes. The verification window opens."),
        ("finalization", end + POST_PERIOD + VERIFICATION_WINDOW,
         "Posted or corrected values bind. SubmitShares becomes callable."),
    )
    return [{"id": i, "epoch": e, "utc": epoch_to_utc(e), "note": n} for i, e, n in points]


def gate_target_atto_usd(steps: int) -> int:
    return int(GATE_BASE_USD * USD * 27**steps // 10**steps)


def to_atto_usd(base_units: int, decimals: int) -> int:
    if not 0 <= decimals <= 18:
        raise ValueError("unsupported token decimals")
    return int(base_units * 10 ** (18 - decimals))


@dataclass(frozen=True)
class WeightRecord:
    """A clamped linear stream weight, as stored in the f02 StreamsRoot."""

    v_start: int
    slope: int
    t_start: int
    floor: int
    cap: int

    def at(self, epoch: int) -> int:
        return max(self.floor, min(self.cap, self.v_start + self.slope * (epoch - self.t_start)))


@dataclass(frozen=True)
class ShareSplit:
    shares: Tuple[int, ...]
    remainders: Tuple[int, ...]
    bumped: Tuple[int, ...]  # Indexes that received one extra unit, in award order.


def split_shares(volumes: Sequence[int]) -> Optional[ShareSplit]:
    """SplitRule of FIP-0118: floor, then one unit each to the largest remainders.

    Equal remainders resolve to the lower registry index. An all-zero vector returns
    None, which means the previous share map stays in force.
    """
    if any(v < 0 for v in volumes):
        raise ValueError("volumes must be non-negative")
    if any(v > MAX_DIVIDEND for v in volumes) or sum(volumes) >= 2**256:
        raise OverflowError("volume exceeds the uint256 fixed-point range")
    total = sum(volumes)
    if total == 0:
        return None
    shares = [v * DENOM // total for v in volumes]
    remainders = [v * DENOM % total for v in volumes]
    order = sorted(range(len(volumes)), key=lambda i: (-remainders[i], i))
    bumped = tuple(order[: DENOM - sum(shares)])
    for i in bumped:
        shares[i] += 1
    return ShareSplit(tuple(shares), tuple(remainders), bumped)


@dataclass(frozen=True)
class Settlement:
    payouts: Tuple[int, ...]
    accrued: int
    dust: int  # Fold remainder. f02 burns it.


def settle(
    segments: Sequence[Tuple[int, Sequence[int]]],
    minted_per_epoch: int,
    weight: int = W2_AFTER_BOOTSTRAP,
) -> Settlement:
    """Pay the service stream over consecutive (epoch count, share map) segments.

    Accrual floors at every epoch and the map folds once per segment, as in f02.
    """
    per_epoch = weight * minted_per_epoch // DENOM
    payouts = [0] * len(segments[0][1])
    accrued = 0
    for epochs, shares in segments:
        if epochs < 0 or len(shares) != len(payouts):
            raise ValueError("malformed segment")
        pool = per_epoch * epochs
        accrued += pool
        for i, share in enumerate(shares):
            payouts[i] += share * pool // DENOM
    return Settlement(tuple(payouts), accrued, accrued - sum(payouts))
