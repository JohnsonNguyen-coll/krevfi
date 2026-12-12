export function projectFundingNet(cost, row, scenario, rates) {
  const [long, short] = cost.legs;
  const ratio = scenario.hours * 3_600_000 / scenario.historyMs;
  const funding = (short.fundingNotional * row.short.total - long.fundingNotional * row.long.total) * ratio;
  // Bullet charges both funding payers and receivers on each settlement.
  const fundingFees = cost.legs.reduce((sum, leg, index) => {
    const historical = index === 0 ? row.long : row.short;
    return sum + (leg.venue === 'bullet' ? 0.05 * leg.fundingNotional * historical.absoluteTotal * ratio : 0);
  }, 0);
  const spread = long.spread + short.spread;
  const slippage = long.slippage + short.slippage;
  const venueFees = rates.some(rate => rate == null) ? null
    : cost.legs.reduce((sum, leg, index) => sum + (leg.buyNotional + leg.sellNotional) * rates[index], 0);
  const net = venueFees == null ? null : funding - fundingFees - venueFees - spread - slippage - cost.platformFee;
  return { funding, fundingFees, spread, slippage, venueFees, net, entryGap: long.buyNotional - short.sellNotional };
}
