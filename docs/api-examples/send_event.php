<?php
// Tri-Pay: send a signed event to Tri-OP (PHP 7.4 or newer, curl extension).
function send_event(string $type, array $data, ?string $eventId = null): array {
    $triop = getenv('TRIOP_BASE_URL') ?: 'https://ops.triconna.com';
    $secret = getenv('TRIPAY_WEBHOOK_SECRET');                 // the shared secret Triconna gave you
    $body = json_encode(['event_id' => $eventId ?: bin2hex(random_bytes(16)), 'type' => $type, 'company_code' => 'TRC', 'data' => $data]);
    $ts = (string) time();
    $sig = hash_hmac('sha256', $ts . '.' . $body, $secret);   // sign exactly these bytes
    $ch = curl_init($triop . '/integrations/tripay/webhooks');
    curl_setopt_array($ch, [CURLOPT_POST => true, CURLOPT_POSTFIELDS => $body, CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 30,
        CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'x-tripay-timestamp: ' . $ts, 'x-tripay-signature: ' . $sig]]);
    $raw = curl_exec($ch); $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE); curl_close($ch);
    $answer = json_decode($raw, true);
    if ($status >= 300) throw new RuntimeException("Tri-OP answered $status: " . ($answer['message'] ?? ''));   // not 2xx: send again later with the same event id
    return $answer;
}
// ---- example: remove the // marks to try it ----
// print_r(send_event('estate.prices.synced', ['estate_ref' => 'TP-EST-ACH', 'prices' => [['size_sqm' => 450, 'price_kobo' => 405000000]]], 'price-sync-1'));
