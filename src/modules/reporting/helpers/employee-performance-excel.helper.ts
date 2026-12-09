import type { EmployeePerformanceEmployee, EmployeePerformanceReportResponse } from '../types/report.types';

function xmlEscape(value: string | number): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildEmployeePerformanceExcel(
  report: EmployeePerformanceReportResponse,
  startDate: string,
  endDate: string
): Buffer {
  const headers = [
    'Employee Name',
    'Employee ID',
    'Customers Created',
    'Total Visits',
    'Total Orders',
    'Order Amount',
    'Total Payments',
    'Payment Amount',
    'Total Feedbacks',
    'Total Images',
    'Working Minutes',
    'Travel Distance',
  ];

  const rows: Array<Array<string | number>> = [
    ['Employee Performance Report', `Date Range: ${startDate} to ${endDate}`],
    headers,
    ...report.employees.map((employee: EmployeePerformanceEmployee) => [
      employee.employeeName,
      employee.employeeCode || employee.userId,
      employee.customersCreated,
      employee.totalVisits,
      employee.totalOrders,
      employee.orderAmount,
      employee.totalPayments,
      employee.paymentAmount,
      employee.totalFeedbacks,
      employee.totalImages,
      employee.workingMinutes,
      employee.travelDistance,
    ]),
  ];

  const table = rows
    .map(
      (row) =>
        `<Row>${row
          .map((value) => `<Cell><Data ss:Type="${typeof value === 'number' ? 'Number' : 'String'}">${xmlEscape(value)}</Data></Cell>`)
          .join('')}</Row>`
    )
    .join('');

  const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Worksheet ss:Name="Employee Performance"><Table>${table}</Table></Worksheet>
</Workbook>`;

  return Buffer.from(xml, 'utf8');
}
