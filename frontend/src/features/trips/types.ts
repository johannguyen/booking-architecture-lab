import type {Reservation,Room} from '../../lib/api';
import type {PaymentSettings} from '../../lib/payments';

export type TripsProps = { rooms: Room[]; ready: boolean; operatorTools?: boolean; payments: PaymentSettings; paymentReturn: boolean; revision: number; onRefresh: () => void; onBackend: (value: string | null) => void };
export type TripActionCallbacks = Pick<TripsProps,'onRefresh'|'onBackend'>;
export type RefundProps = TripActionCallbacks & {reservationId:string};
export type ManageStayProps = TripActionCallbacks & {items:Reservation[];operator:boolean};
