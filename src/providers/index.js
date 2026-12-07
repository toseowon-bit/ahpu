import {createDemoProvider} from './demo.js';
import {createSupabaseCatalog} from './supabase-catalog.js';
import {createSupabaseReadFromEnv, readKeyFromEnv} from '../db/supabase.js';
// 절대로 live 실패 후 demo로 대체하지 않는다.
export function createProvider(mode = 'demo') {
 if (mode !== 'demo') throw new Error('실제 API 및 제품 카탈로그 검증 전에는 DATA_PROVIDER=demo만 사용할 수 있습니다.');
 return createDemoProvider();
}

// 제품 카탈로그 선택: publishable 키가 있으면 Supabase, 없으면 가상(demo) 카탈로그.
// (적재용 .env에는 SUPABASE_URL과 secret 키만 있을 수 있다. 그때는 앱이 계속 가상 카탈로그를 쓴다.)
// 키가 있는데 설정이 잘못되면 가상 데이터로 숨기지 않고 'misconfigured'로 오류를 낸다.
export function createCatalogFromEnv(env = process.env) {
 if (!readKeyFromEnv(env)) return createProvider(env.DATA_PROVIDER || 'demo');
 try {
  return createSupabaseCatalog({rest: createSupabaseReadFromEnv(env)});
 } catch (e) {
  const fail = async () => { throw e; };
  return {kind: 'misconfigured', search: fail, getProduct: fail, listEvents: fail, safety: fail};
 }
}
