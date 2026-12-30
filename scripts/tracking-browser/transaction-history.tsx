import {createRoot} from 'react-dom/client';
import {TransactionHistory} from '@/components/transaction-history';
createRoot(document.getElementById('root')!).render(<main className="p-3"><TransactionHistory/></main>);
