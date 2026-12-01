export const settingLimits = {
  batchSize: { min: 1, max: 10, default: 10 },
  dailyLimit: { min: 1, max: 50, default: 20 },
  navigationDelayMs: { min: 5000, max: 300000, default: 15000 },
  actionDelayMs: { min: 1000, max: 30000, default: 2500 },
} as const;
