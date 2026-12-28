/** How a ticket is written for customers and staff. The letter keeps it apart from an order number. */
export const ticketName = (number: number): string => `T-${number}`;
