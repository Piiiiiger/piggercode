/** Recognizes the existing local-credential quota-source ID format. */
export function isNativeLocalCredentialUsageSourceProfileId(profileId: string): boolean {
  return /^native:[a-f0-9]{48}$/u.test(profileId);
}
