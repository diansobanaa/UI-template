with open('contracts/UI_ESP32_OPENAPI.yaml', 'r', encoding='utf-8') as f:
    text = f.read()

target = '  /api/v1/well-pump:'
addition = '''  /api/v1/system/firmware-update:
    post:
      tags: [System]
      operationId: updateFirmwareOta
      summary: Stream chunked firmware binary to inactive OTA partition with safety interlocks
      security:
        - BearerAuth: []
      requestBody:
        required: true
        content:
          application/octet-stream:
            schema:
              type: string
              format: binary
      responses:
        "200":
          description: Firmware update committed; safe reboot initiated
          content:
            application/json:
              schema:
                type: object
                required: [success, status, targetPartition, message]
                properties:
                  success: { type: boolean }
                  status: { type: string }
                  targetPartition: { type: string }
                  message: { type: string }
        "202":
          description: Firmware staged successfully, but reboot deferred due to active greenhouse operations
          content:
            application/json:
              schema:
                type: object
                required: [success, status, targetPartition, message]
                properties:
                  success: { type: boolean }
                  status: { type: string }
                  targetPartition: { type: string }
                  message: { type: string }
        "401":
          $ref: "#/components/responses/UnauthorizedError"
        "409":
          $ref: "#/components/responses/ConflictError"
        "413":
          description: Payload too large (binary exceeds 3MB)
        "422":
          $ref: "#/components/responses/ValidationError"
        "500":
          $ref: "#/components/responses/InternalError"
        "503":
          $ref: "#/components/responses/ServiceUnavailableError"

  /api/v1/well-pump:'''

assert target in text, 'target not found'
text = text.replace(target, addition, 1)

with open('contracts/UI_ESP32_OPENAPI.yaml', 'w', encoding='utf-8', newline='') as f:
    f.write(text)

print("SUCCESS")

