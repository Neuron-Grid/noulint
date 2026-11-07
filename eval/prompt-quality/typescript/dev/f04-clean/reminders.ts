export type Invoice = {
    id: string;
    customerEmail: string;
    amountCents: number;
    dueDate: string;
};

export type Mailer = {
    send: (message: {
        to: string;
        subject: string;
        body: string;
    }) => Promise<void>;
};

export const reminderMessage = (invoice: Invoice) => ({
    to: invoice.customerEmail,
    subject: `Payment reminder for invoice ${invoice.id}`,
    body: `Invoice ${invoice.id} for ${(invoice.amountCents / 100).toFixed(2)} was due on ${invoice.dueDate}.`,
});

export const sendPaymentReminder = async (
    mailer: Mailer,
    invoice: Invoice,
): Promise<void> => {
    await mailer.send(reminderMessage(invoice));
};
