-- Unir clientes duplicados: los abonos son inmutables, pero al unir dos fichas hay que poder
-- cambiarles de dueño. Solo se permite cambiar la ficha del cliente; ningún otro dato.
CREATE FUNCTION erp_customer_payment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(NEW) - 'customerId') = (to_jsonb(OLD) - 'customerId') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% es inmutable; registra una operación compensatoria', TG_TABLE_NAME USING ERRCODE = '23000';
END;
$$;
DROP TRIGGER "CustomerPayment_immutable" ON "CustomerPayment";
CREATE TRIGGER "CustomerPayment_immutable" BEFORE UPDATE OR DELETE ON "CustomerPayment"
FOR EACH ROW EXECUTE FUNCTION erp_customer_payment_guard();
