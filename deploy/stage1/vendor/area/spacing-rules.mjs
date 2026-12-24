export const spacing = Object.freeze({preferred:18, compact:15, sideTable:4, chairs:24, boundary:2, passage:36});
export const coffeeClearance = profile => spacing[profile === 'compact' ? 'compact' : 'preferred'];
