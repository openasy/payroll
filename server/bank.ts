// The bank's payment file for a run: what each person is paid (net pay and expenses paid back) to their IBAN. As CSV,
// which Turkish banks' bulk salary upload takes after mapping its columns, or as an ISO 20022 credit transfer
// (pain.001.001.03, category purpose SALA) for banks that take one. People without an IBAN are left out and listed.
import { csvText } from "./csv.ts";
import { decimalText } from "./money.ts";

export interface Payment {
  name: string;
  iban: string;
  amount: number;
  employeeId: string | null;
  reference: string;
}

export interface Debtor {
  name: string;
  iban: string | null;
  bic: string | null;
}

export function bankCsv(payments: Payment[], description: string, sep: string, decimal: string): string {
  const rows: Array<Array<string | number | null>> = [["name", "iban", "amount", "currency", "description", "employee_number"]];
  for (const p of payments) rows.push([p.name, p.iban, decimalText(p.amount, decimal), "TRY", description.slice(0, 140), p.employeeId]);
  return csvText(rows, sep);
}

const xml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/[^\x09\x0a\x0d\x20-￿]/g, "");
/** pain.001 allows a restricted Latin set in names and texts; Turkish letters are written without their marks. */
const latin = (s: string, max: number) =>
  s
    .replace(/ı/g, "i")
    .replace(/İ/g, "I")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9/\-?:().,'+ ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

export function bankPain001(payments: Payment[], o: { debtor: Debtor; messageId: string; createdAt: string; payDate: string; description: string }): string {
  const sum = payments.reduce((n, p) => n + p.amount, 0);
  const tx = payments
    .map(
      (p) => `      <CdtTrfTxInf>
        <PmtId><EndToEndId>${xml(latin(p.reference, 35))}</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="TRY">${decimalText(p.amount)}</InstdAmt></Amt>
        <Cdtr><Nm>${xml(latin(p.name, 70))}</Nm></Cdtr>
        <CdtrAcct><Id><IBAN>${p.iban}</IBAN></Id></CdtrAcct>
        <RmtInf><Ustrd>${xml(latin(o.description, 140))}</Ustrd></RmtInf>
      </CdtTrfTxInf>`,
    )
    .join("\n");
  const agent = o.debtor.bic ? `<BIC>${o.debtor.bic}</BIC>` : "<Othr><Id>NOTPROVIDED</Id></Othr>";
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>${xml(latin(o.messageId, 35))}</MsgId>
      <CreDtTm>${o.createdAt.slice(0, 19)}</CreDtTm>
      <NbOfTxs>${payments.length}</NbOfTxs>
      <CtrlSum>${decimalText(sum)}</CtrlSum>
      <InitgPty><Nm>${xml(latin(o.debtor.name, 70))}</Nm></InitgPty>
    </GrpHdr>
    <PmtInf>
      <PmtInfId>${xml(latin(o.messageId, 35))}</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <BtchBookg>true</BtchBookg>
      <NbOfTxs>${payments.length}</NbOfTxs>
      <CtrlSum>${decimalText(sum)}</CtrlSum>
      <PmtTpInf><CtgyPurp><Cd>SALA</Cd></CtgyPurp></PmtTpInf>
      <ReqdExctnDt>${o.payDate}</ReqdExctnDt>
      <Dbtr><Nm>${xml(latin(o.debtor.name, 70))}</Nm></Dbtr>
      <DbtrAcct><Id><IBAN>${o.debtor.iban ?? ""}</IBAN></Id></DbtrAcct>
      <DbtrAgt><FinInstnId>${agent}</FinInstnId></DbtrAgt>
      <ChrgBr>SLEV</ChrgBr>
${tx}
    </PmtInf>
  </CstmrCdtTrfInitn>
</Document>
`;
}
