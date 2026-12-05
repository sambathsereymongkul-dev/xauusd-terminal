"""
Broker specification verification, ATR stop-loss calculation, and risk-based position sizing.
"""

from __future__ import annotations

import math
from dataclasses import dataclass


@dataclass(frozen=True)
class BrokerSpec:
    symbol: str = "XAUUSD"
    contract_size: float = 100.0  # 1.00 standard lot = 100 troy oz
    tick_size: float = 0.01       # $0.01 per oz
    tick_value: float = 1.00      # $1.00 per tick on 1.00 lot ($0.01 * 100 oz)
    min_lot: float = 0.01
    max_lot: float = 100.0
    lot_step: float = 0.01

    def verify(self) -> None:
        if self.contract_size <= 0 or self.tick_size <= 0 or self.tick_value <= 0:
            raise ValueError("Invalid broker contract specifications.")
        expected_tick_value = round(self.contract_size * self.tick_size, 6)
        if abs(expected_tick_value - self.tick_value) > 1e-6:
            raise ValueError(
                f"Tick value mismatch: expected {expected_tick_value}, got {self.tick_value}"
            )
        if self.min_lot <= 0 or self.lot_step <= 0 or self.max_lot < self.min_lot:
            raise ValueError("Invalid lot constraints.")


DEFAULT_XAU_SPEC = BrokerSpec()


def compute_atr_stop_distance(atr: float, atr_sl_mult: float = 1.5, min_sl_dist: float = 8.0) -> float:
    if atr is None or not math.isfinite(atr) or atr <= 0:
        return min_sl_dist
    return max(min_sl_dist, atr * atr_sl_mult)


def calculate_position_size(
    equity: float,
    risk_pct: float,
    sl_dist: float,
    spec: BrokerSpec = DEFAULT_XAU_SPEC,
) -> dict:
    """
    Calculate lot size strictly respecting broker contract size, tick value,
    and lot step constraints.
    """
    spec.verify()
    if equity <= 0 or risk_pct <= 0 or sl_dist <= 0:
        return {"lots": 0.0, "dollar_risk": 0.0, "actual_planned_loss": 0.0}

    dollar_risk = equity * (risk_pct / 100.0)
    raw_lots = dollar_risk / (sl_dist * spec.contract_size)
    stepped = math.floor(raw_lots / spec.lot_step) * spec.lot_step
    lots = round(min(spec.max_lot, max(spec.min_lot, stepped)), 2)
    actual_planned_loss = lots * sl_dist * spec.contract_size

    return {
        "lots": lots,
        "dollar_risk": dollar_risk,
        "actual_planned_loss": actual_planned_loss,
    }
