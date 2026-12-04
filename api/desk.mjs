import {handleRequest} from '../server.mjs';

export default function handler(request,response) {
  const url = new URL(request.url,'https://localhost');
  const path = url.searchParams.get('desk_path');
  if (path?.startsWith('/') && !path.startsWith('//')) {
    url.searchParams.delete('desk_path');
    const query = url.searchParams.toString();
    request.url = path+(query ? '?'+query : '');
  }
  return handleRequest(request,response);
}
