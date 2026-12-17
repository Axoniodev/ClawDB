export async function apiFetch(path, { token, ...options }) {
  const response = await fetch('/api/v1' + path, {
    ...options,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    redirect: 'error',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(data.message || 'Request failed (' + response.status + ')');
  return data;
}
export function Button(props) {
  return <button {...props} />;
}
