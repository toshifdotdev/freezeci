import { versionLimit } from '@freezeci/contracts/limit';
import { Compatibility } from '../src/compatibility';

// Only the numeric limit crosses the export boundary. The data-free page
// never decodes an investigation or needs the runtime schema compiler.
export default function Page() {
  return <Compatibility versionLimit={versionLimit} />;
}
