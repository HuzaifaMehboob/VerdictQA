import type { Booking } from './types.js';
import { formatDate } from './format.js';

export class BookingService {
  cancel(booking: Booking): void {
    booking.status = 'cancelled';
  }

  create(guests: number, date: string): Booking {
    return { id: formatDate(date), guests, status: 'pending' };
  }
}
