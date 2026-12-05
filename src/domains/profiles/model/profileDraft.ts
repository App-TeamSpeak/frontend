import { avatarUrlError, isAvatarUrl } from './avatarUrl';

export const profileFields = [
  ['nombre', 'Nombre'],
  ['apellido', 'Apellido'],
  ['username', 'Nombre de usuario'],
  ['avatarUrl', 'Avatar HTTPS (opcional)'],
] as const;

export type ProfileField = typeof profileFields[number][0];
export type ProfileDraft = Record<ProfileField, string>;
export type ProfileDraftErrors = Partial<Record<ProfileField, string>>;
export type EditableProfile = { nombre: string; apellido: string; username: string; avatarUrl: string | null };
export type ProfileUpdate = Partial<EditableProfile>;

export function toProfileDraft(profile: EditableProfile): ProfileDraft {
  return {
    nombre: profile.nombre,
    apellido: profile.apellido,
    username: profile.username,
    avatarUrl: profile.avatarUrl ?? '',
  };
}

export function normalizeProfileDraft(draft: ProfileDraft): ProfileDraft {
  return Object.fromEntries(profileFields.map(([field]) => [field, draft[field].trim()])) as ProfileDraft;
}

export function validateProfileDraft(draft: ProfileDraft): ProfileDraftErrors {
  const errors: ProfileDraftErrors = {};
  for (const field of ['nombre', 'apellido'] as const) {
    if (!draft[field] || draft[field].length > 100) errors[field] = 'Escribe entre 1 y 100 caracteres.';
  }
  if (!/^[A-Za-z0-9_-]{8,30}$/.test(draft.username)) {
    errors.username = 'Usa de 8 a 30 letras ASCII, números, guiones o guiones bajos.';
  }
  if (draft.avatarUrl && !isAvatarUrl(draft.avatarUrl)) errors.avatarUrl = avatarUrlError;
  return errors;
}

export function profileDraftHasChanges(profile: EditableProfile, draft: ProfileDraft): boolean {
  const current = toProfileDraft(profile);
  return profileFields.some(([field]) => current[field] !== draft[field].trim());
}

export function profilePatchFromDraft(profile: EditableProfile, draft: ProfileDraft): ProfileUpdate {
  return profileFields.reduce<ProfileUpdate>((patch, [field]) => {
    const value = field === 'avatarUrl' ? draft[field] || null : draft[field];
    if (value !== profile[field]) Object.assign(patch, { [field]: value });
    return patch;
  }, {});
}
