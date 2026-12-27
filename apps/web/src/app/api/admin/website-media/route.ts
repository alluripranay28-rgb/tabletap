import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { MEDIA_MAX_BYTES, MEDIA_TYPES, validateMedia, mediaSignature } from '@/lib/website-media';

export async function POST(request: Request) {
  const fail = (message: string, status = 400) => Response.json({ error: message }, { status });
  if (request.headers.get('sec-fetch-site') === 'cross-site') return fail('Forbidden', 403);
  const supabase = await createClient();
  const { data: me } = await supabase.auth.getUser();
  if (!me.user) return fail('Sign in again.', 401);
  const { data: admin } = await supabase.from('platform_admins').select('admin_role')
    .eq('auth_user_id', me.user.id).maybeSingle();
  if (admin?.admin_role !== 'super_admin') return fail('Super Admin only.', 403);
  if (Number(request.headers.get('content-length')) > MEDIA_MAX_BYTES + 65536) return fail('Upload exceeds 10 MiB.', 413);
  let form: FormData;
  try { form = await request.formData(); } catch { return fail('Invalid upload.'); }
  const id = String(form.get('id') ?? '');
  const expected = Number(form.get('expected'));
  const alt = String(form.get('alt') ?? '').trim();
  const description = String(form.get('description') ?? '').trim();
  const restore = form.has('restore') ? Number(form.get('restore')) : null;
  if (!/^[0-9a-f-]{36}$/i.test(id) || !form.has('expected') || !Number.isSafeInteger(expected) || expected < 0 ||
      (restore !== null && (!Number.isSafeInteger(restore) || restore < 0)) || alt.length > 500 || description.length > 1000) {
    return fail('Invalid media edit.');
  }
  const { data: asset } = await supabase.from('website_media').select('id').eq('id', id).eq('is_active', true).maybeSingle();
  if (!asset) return fail('Media asset not found.', 404);
  const file = form.get('file');
  let path: string | null = null;
  if (file instanceof File && file.size) {
    if (restore !== null) return fail('Cannot replace and restore together.');
    const error = validateMedia(file);
    if (error) return fail(error);
    const header = new Uint8Array(await file.slice(0, 32).arrayBuffer());
    if (!mediaSignature(header, file.type)) return fail('File contents do not match the selected media format.');
    path = 'site/replacements/' + id + '/' + crypto.randomUUID() + '.' + MEDIA_TYPES[file.type];
    const { error: uploadError } = await supabase.storage.from('website-media').upload(path, file, {
      upsert: false, contentType: file.type, cacheControl: '31536000',
    });
    if (uploadError) return fail(uploadError.message);
  }
  const { data, error } = await supabase.rpc('save_website_media_revision', {
    p_media_id: id, p_expected_version: expected, p_alt_text: alt, p_description: description,
    p_storage_path: path, p_restore_version: restore,
  });
  if (error) return fail(error.message, error.code === '40001' ? 409 : 400);
  revalidatePath('/');
  return Response.json({ version: data });
}
