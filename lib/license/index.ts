export { startScheduler, stopScheduler } from './scheduler';
export { activateWithCode, installLicense, removeLicense, sendSupportRequest, syncOnce } from './manage';
export { effectiveSync, licenseServerUrl, loadState, updateState, LICENSE_COLLECTION } from './state';
export { buildReport } from './report';
export {
  daysLeft, hasEntitlement, licenseCoversHost, licenseValidity, usersOverSeats, verifyLicense,
} from './key';
export type {
  License, LicenseNotice, LicenseReport, LicenseStateFile, LicenseValidity, SyncSetting,
} from './types';
export { DEFAULT_LICENSE_SERVER, EXPIRY_NOTICE_DAYS } from './types';
